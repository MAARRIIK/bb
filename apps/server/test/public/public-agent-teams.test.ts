import { eq } from "drizzle-orm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setLocalServerOwnerPassword } from "@bb/config/server-owner-auth";
import { HOST_API_AUTH_HEADER } from "@bb/host-daemon-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/browser";
import {
  agentTeamDefinitionSchema,
  threadSchema,
  type PromptInput,
} from "@bb/domain";
import { resolvePluginMention } from "../../src/services/plugins/plugin-agent-contributions.js";
import { listPendingQueuedCommandsForHost } from "../helpers/commands.js";
import { seedThread } from "../helpers/seed.js";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import {
  createTestAppHarness,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import {
  acceptAgentTeamRequestInTransaction,
  getAgentTeamRequest,
  saveAgentTeamDefinition,
  agentTeamTaskExecutions,
  agentTeamChatIntents,
  agentTeamChatLaunches,
  agentTeamRequests,
  events,
  queuedThreadMessages,
  setProjectAgentTeam,
  threadMessageMutations,
  threadTurnRequests,
  agentTeams,
  threads,
} from "@bb/db";

vi.mock(
  "../../src/services/plugins/plugin-agent-contributions.js",
  async (original) => ({
    ...(await original<
      typeof import("../../src/services/plugins/plugin-agent-contributions.js")
    >()),
    resolvePluginMention: vi.fn(),
  }),
);

afterEach(() => {
  vi.mocked(resolvePluginMention).mockReset();
});

function fixture(harness: TestAppHarness) {
  const data = seedProviderTransitionInput(harness);
  const definition = agentTeamDefinitionSchema.parse({
    id: "configuration-team",
    projectId: data.thread.projectId,
    name: "Configuration team",
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "team-rules", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 5, maxDepth: 0 },
    roles: [
      {
        id: "lead",
        name: "Lead",
        kind: "orchestrator",
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "accept-edits",
        accountBindingId: null,
        instructions: {
          systemPrompt: "original-prompt",
          rules: "",
          revision: 0,
        },
        delegation: {
          enabled: false,
          allowedRoleIds: [],
          maxChildren: 0,
          maxConcurrentChildren: 0,
        },
      },
    ],
    edges: [],
  });
  const sdk = createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://localhost",
      runtime: "node",
      fetch: async (input, init) => harness.app.fetch(new Request(input, init)),
    }),
  }).experimental_agentTeams;
  return { ...data, definition, sdk, projectId: data.thread.projectId };
}

function graphDefinition(f: ReturnType<typeof fixture>, revision = 1) {
  const lead = f.definition.roles[0]!;
  return agentTeamDefinitionSchema.parse({
    ...f.definition,
    revision,
    limits: { ...f.definition.limits, maxDepth: 1 },
    roles: [
      {
        ...lead,
        delegation: {
          enabled: true,
          allowedRoleIds: ["worker"],
          maxChildren: 1,
          maxConcurrentChildren: 1,
        },
      },
      { ...lead, id: "worker", name: "Worker", kind: "worker" },
    ],
    edges: [
      {
        id: "lead-success",
        fromRoleId: "lead",
        toRoleId: "worker",
        trigger: "success",
      },
    ],
  });
}

function executableGraphDefinition(
  f: ReturnType<typeof fixture>,
  revision = 1,
) {
  return agentTeamDefinitionSchema.parse({
    ...f.definition,
    revision,
    limits: { ...f.definition.limits, maxDepth: 1 },
    execution: {
      mode: "graph-v1",
      graph: {
        version: 1,
        entryNodeId: "entry",
        nodes: [{ id: "entry", roleId: "lead" }],
        edges: [],
        fanout: "all-matching-edges",
        joins: [],
        limits: {
          maxConcurrentStages: 1,
          maxTransitions: 4,
          maxVisitsPerNode: 2,
          maxTraversalsPerEdge: 1,
          maxReworksPerBranch: 0,
          maxControlTurns: 4,
          deadlineMs: 60_000,
        },
      },
    },
  });
}

const graphDraftCases = [
  { name: "legacy role edges", makeDefinition: graphDefinition },
  {
    name: "explicit graph mode with empty legacy and graph edges",
    makeDefinition: executableGraphDefinition,
  },
];

function graphMentionInput(): PromptInput[] {
  return [
    {
      type: "text",
      text: "@Task",
      mentions: [
        {
          start: 0,
          end: 5,
          resource: {
            kind: "plugin",
            pluginId: "graph-capability-fixture",
            itemId: "task",
            label: "Task",
          },
        },
      ],
    },
  ];
}

function assertNoGraphRuntime(harness: TestAppHarness, hostId: string) {
  expect(harness.db.select().from(agentTeamRequests).all()).toEqual([]);
  expect(harness.db.select().from(agentTeamTaskExecutions).all()).toEqual([]);
  expect(harness.db.select().from(agentTeamChatLaunches).all()).toEqual([]);
  expect(harness.db.select().from(threadTurnRequests).all()).toEqual([]);
  expect(
    harness.db
      .select()
      .from(events)
      .all()
      .filter((event) => event.type === "client/turn/requested"),
  ).toEqual([]);
  expect(listPendingQueuedCommandsForHost(hostId)).toEqual([]);
}

describe("public project agent team configuration", () => {
  it.each(graphDraftCases)(
    "stores $name but rejects binding without changing the draft or binding",
    async ({ makeDefinition }) => {
      await withTestHarness(async (harness) => {
        const f = fixture(harness);
        const graph = makeDefinition(f);
        expect(
          await f.sdk.save({
            projectId: f.projectId,
            definition: graph,
            expectedRevision: null,
          }),
        ).toEqual(graph);
        expect(
          await f.sdk.get({ projectId: f.projectId, teamId: graph.id }),
        ).toEqual(graph);
        await expect(
          f.sdk.bind({
            projectId: f.projectId,
            teamId: graph.id,
            expectedTeamRevision: 1,
            expectedRevision: null,
          }),
        ).rejects.toMatchObject({
          status: 409,
          code: "agent_team_graph_unsupported",
        });
        expect(await f.sdk.list({ projectId: f.projectId })).toEqual({
          teams: [graph],
          binding: null,
        });
        expect(resolvePluginMention).not.toHaveBeenCalled();
        assertNoGraphRuntime(harness, f.host.id);
      });
    },
  );

  it.each(graphDraftCases)(
    "refuses fresh create, send and queue for bound $name before callbacks or mutation receipts",
    async ({ makeDefinition }) => {
      await withTestHarness(async (harness) => {
        const f = fixture(harness);
        const graph = makeDefinition(f);
        await f.sdk.save({
          projectId: f.projectId,
          definition: graph,
          expectedRevision: null,
        });
        setProjectAgentTeam(harness.db, {
          projectId: f.projectId,
          teamId: graph.id,
          expectedRevision: null,
        });
        expect(await f.sdk.destination({ threadId: f.thread.id })).toEqual({
          kind: "team-unconfigured",
          activeTeamLaunch: null,
        });
        const initialThreads = harness.db.select().from(threads).all();
        const post = (path: string, body: object) =>
          harness.app.request(path, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
        for (const [path, body] of [
          [
            "/api/v1/threads",
            {
              projectId: f.projectId,
              origin: "sdk",
              environment: { type: "reuse", environmentId: f.environment.id },
              input: graphMentionInput(),
              clientMutationId: "graph-create",
              clientMessageId: "graph-create-message",
            },
          ],
          [
            `/api/v1/threads/${f.thread.id}/send`,
            {
              input: graphMentionInput(),
              mode: "auto",
              clientMutationId: "graph-send",
              clientMessageId: "graph-send-message",
            },
          ],
          [
            `/api/v1/threads/${f.thread.id}/queued-messages`,
            {
              input: graphMentionInput(),
              clientMutationId: "graph-queue",
              clientMessageId: "graph-queue-message",
            },
          ],
        ] as const) {
          const response = await post(path, body);
          expect(response.status).toBe(409);
          expect(await response.json()).toMatchObject({
            code: "agent_team_graph_unsupported",
          });
        }
        expect(resolvePluginMention).not.toHaveBeenCalled();
        expect(harness.db.select().from(threads).all()).toEqual(initialThreads);
        expect(harness.db.select().from(agentTeamChatIntents).all()).toEqual(
          [],
        );
        expect(harness.db.select().from(threadMessageMutations).all()).toEqual(
          [],
        );
        expect(harness.db.select().from(queuedThreadMessages).all()).toEqual(
          [],
        );
        expect(
          await f.sdk.get({ projectId: f.projectId, teamId: graph.id }),
        ).toEqual(graph);
        assertNoGraphRuntime(harness, f.host.id);
      });
    },
  );

  it.each(graphDraftCases)(
    "replays accepted manual receipts after the attached draft gains $name",
    async ({ makeDefinition }) => {
      await withTestHarness(async (harness) => {
        const f = fixture(harness);
        await f.sdk.save({
          projectId: f.projectId,
          definition: f.definition,
          expectedRevision: null,
        });
        await f.sdk.bind({
          projectId: f.projectId,
          teamId: f.definition.id,
          expectedTeamRevision: 1,
          expectedRevision: null,
        });
        const sdk = createBbSdk({
          transport: createHttpTransport({
            baseUrl: "http://localhost",
            runtime: "node",
            fetch: async (input, init) =>
              harness.app.fetch(new Request(input, init)),
          }),
        });
        vi.mocked(resolvePluginMention).mockResolvedValue({
          ok: true,
          context: "Frozen graph capability context",
          images: [],
        });
        const request = {
          threadId: f.thread.id,
          input: graphMentionInput(),
          mode: "auto" as const,
          sendAt: Date.now() + 3_600_000,
          clientMutationId: "manual-send",
          clientMessageId: "manual-send-message",
        };
        const send = await sdk.threads.send(request);
        expect(send.delivery).toBe("queued");
        const createBody = {
          projectId: f.projectId,
          origin: "sdk",
          environment: { type: "reuse", environmentId: f.environment.id },
          input: graphMentionInput(),
          sendAt: request.sendAt,
          clientMutationId: "manual-create",
          clientMessageId: "manual-create-message",
        };
        const create = () =>
          harness.app.request("/api/v1/threads", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(createBody),
          });
        const created = await create();
        expect(created.status).toBe(201);
        const origin = threadSchema.parse(await created.json());
        expect(resolvePluginMention).toHaveBeenCalledTimes(2);
        const graph = makeDefinition(f, 2);
        await f.sdk.save({
          projectId: f.projectId,
          definition: graph,
          expectedRevision: 1,
        });
        expect(await f.sdk.destination({ threadId: f.thread.id })).toEqual({
          kind: "team-unconfigured",
          activeTeamLaunch: null,
        });
        expect(await sdk.threads.send(request)).toEqual(send);
        const replay = await create();
        expect(replay.status).toBe(201);
        expect(threadSchema.parse(await replay.json()).id).toBe(origin.id);
        expect(resolvePluginMention).toHaveBeenCalledTimes(2);
        expect(
          harness.db.select().from(agentTeamChatIntents).all(),
        ).toHaveLength(2);
        expect(
          harness.db.select().from(threadMessageMutations).all(),
        ).toHaveLength(2);
        expect(
          harness.db.select().from(queuedThreadMessages).all(),
        ).toHaveLength(2);
        assertNoGraphRuntime(harness, f.host.id);
      });
    },
  );

  it("shares save/read/attach revisions through the SDK and preserves accepted settings", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      expect(await f.sdk.list({ projectId: f.projectId })).toEqual({
        teams: [],
        binding: null,
      });
      expect(
        await f.sdk.save({
          projectId: f.projectId,
          definition: f.definition,
          expectedRevision: null,
        }),
      ).toEqual(f.definition);
      const binding = await f.sdk.bind({
        projectId: f.projectId,
        teamId: f.definition.id,
        expectedTeamRevision: 1,
        expectedRevision: null,
      });
      expect(binding).toMatchObject({ teamId: f.definition.id, revision: 1 });
      const accepted = harness.db.transaction((tx) =>
        acceptAgentTeamRequestInTransaction(tx, {
          projectId: f.projectId,
          originThreadId: f.thread.id,
          originRequestId: "config-source",
          idempotencyKey: "config-source",
          input: [{ type: "text", text: "frozen-source", mentions: [] }],
          permissionCeiling: "accept-edits",
        }),
      );
      const updated = agentTeamDefinitionSchema.parse({
        ...f.definition,
        revision: 2,
        instructions: { rules: "changed-rules", revision: 1 },
      });
      await f.sdk.save({
        projectId: f.projectId,
        definition: updated,
        expectedRevision: 1,
      });
      expect(
        await f.sdk.get({ projectId: f.projectId, teamId: f.definition.id }),
      ).toEqual(updated);
      expect(
        getAgentTeamRequest(harness.db, accepted.request.id)?.snapshot,
      ).toEqual(f.definition);
      await expect(
        f.sdk.bind({
          projectId: f.projectId,
          teamId: f.definition.id,
          expectedTeamRevision: 1,
          expectedRevision: binding!.revision,
        }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        f.sdk.save({
          projectId: f.projectId,
          definition: updated,
          expectedRevision: 1,
        }),
      ).rejects.toMatchObject({ status: 409 });
    });
  });

  it("allows one concurrent binding winner and rejects stale binding mutations", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      await f.sdk.save({
        projectId: f.projectId,
        definition: f.definition,
        expectedRevision: null,
      });
      const results = await Promise.allSettled(
        [1, 2].map(() =>
          f.sdk.bind({
            projectId: f.projectId,
            teamId: f.definition.id,
            expectedTeamRevision: 1,
            expectedRevision: null,
          }),
        ),
      );
      expect(
        results.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      expect(
        results.filter((result) => result.status === "rejected"),
      ).toHaveLength(1);
      const { binding } = await f.sdk.list({ projectId: f.projectId });
      const detached = await f.sdk.bind({
        projectId: f.projectId,
        teamId: null,
        expectedTeamRevision: null,
        expectedRevision: binding!.revision,
      });
      expect(detached).toMatchObject({
        teamId: null,
        revision: binding!.revision + 1,
      });
      const rebound = await f.sdk.bind({
        projectId: f.projectId,
        teamId: f.definition.id,
        expectedTeamRevision: 1,
        expectedRevision: detached!.revision,
      });
      expect(rebound!.revision).toBe(binding!.revision + 2);
      await expect(
        f.sdk.bind({
          projectId: f.projectId,
          teamId: null,
          expectedTeamRevision: null,
          expectedRevision: binding!.revision,
        }),
      ).rejects.toMatchObject({ status: 409 });
    });
  });

  it("rejects machine access and invalid project/settings scope before mutation", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const path = `/api/v1/projects/${f.projectId}/agent-teams`;
      for (const [url, method, body] of [
        [path, "GET", undefined],
        [`${path}/${f.definition.id}`, "GET", undefined],
        [path, "POST", { definition: f.definition, expectedRevision: null }],
        [
          `/api/v1/projects/${f.projectId}/agent-team`,
          "POST",
          { teamId: null, expectedRevision: null, expectedTeamRevision: null },
        ],
      ] as const) {
        const response = await harness.app.request(url, {
          method,
          headers: {
            "x-bb-gate-auth": "machine",
            "content-type": "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        expect(response.status).toBe(403);
      }
      const invalid = await harness.app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          definition: {
            ...f.definition,
            roles: [{ ...f.definition.roles[0], unexpectedSetting: true }],
          },
          expectedRevision: null,
        }),
      });
      expect(invalid.status).toBe(400);
      const mismatch = await harness.app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          definition: { ...f.definition, projectId: "another-project" },
          expectedRevision: null,
        }),
      });
      expect(mismatch.status).toBe(400);
      expect(await f.sdk.list({ projectId: f.projectId })).toEqual({
        teams: [],
        binding: null,
      });
    });
  });
  it("rejects actual paired-machine credentials while accepting an owner session", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-team-owner-"));
    try {
      await setLocalServerOwnerPassword({
        dataDir,
        username: "owner",
        password: "test team owner password",
      });
      const harness = await createTestAppHarness({
        dataDir,
        ownerAuthEnabled: true,
      });
      try {
        const f = fixture(harness);
        const key = await harness.deps.machineAuth.issueDaemonHostKey({
          hostId: f.host.id,
        });
        const headers = {
          [HOST_API_AUTH_HEADER]: key,
          "x-bb-gate-auth": "session",
          "content-type": "application/json",
        };
        const listPath = `/api/v1/projects/${f.projectId}/agent-teams`;
        for (const [path, method, body] of [
          [listPath, "GET", undefined],
          [`/api/v1/threads/${f.thread.id}/team-activity`, "GET", undefined],
          [`${listPath}/${f.definition.id}`, "GET", undefined],
          [
            listPath,
            "POST",
            { definition: f.definition, expectedRevision: null },
          ],
          [
            `/api/v1/projects/${f.projectId}/agent-team`,
            "POST",
            {
              teamId: null,
              expectedRevision: null,
              expectedTeamRevision: null,
            },
          ],
        ] as const) {
          const response = await harness.app.request(path, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
          });
          expect(response.status).toBe(403);
        }
        const machineDestination = await harness.app.request(
          `/api/v1/threads/${f.thread.id}/team-destination`,
          { headers },
        );
        expect(machineDestination.status).toBe(200);
        expect(await machineDestination.json()).toEqual({
          kind: "provider",
          reason: "project-default",
          activeTeamLaunch: null,
        });
        expect(
          (
            await harness.app.request(listPath, {
              headers: { "x-bb-gate-auth": "session" },
            })
          ).status,
        ).toBe(401);
        const login = await harness.app.request("/api/v1/owner-auth/login", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://bb.example.test",
          },
          body: JSON.stringify({
            username: "owner",
            password: "test team owner password",
          }),
        });
        expect(login.status).toBe(200);
        const cookie = login.headers.get("set-cookie")!.split(";", 1)[0]!;
        const save = await harness.app.request(listPath, {
          method: "POST",
          headers: { cookie, "content-type": "application/json" },
          body: JSON.stringify({
            definition: f.definition,
            expectedRevision: null,
          }),
        });
        expect(save.status).toBe(200);
        const list = await harness.app.request(listPath, {
          headers: { cookie },
        });
        expect(await list.json()).toMatchObject({
          teams: [f.definition],
          binding: null,
        });
      } finally {
        await harness.cleanup();
      }
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
  it("reads effective destinations from binding and execution ownership without private settings", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      expect(await f.sdk.destination({ threadId: f.thread.id })).toEqual({
        kind: "provider",
        reason: "project-default",
        activeTeamLaunch: null,
      });
      harness.db
        .update(threads)
        .set({ executionKind: "team-origin" })
        .where(eq(threads.id, f.thread.id))
        .run();
      expect(await f.sdk.destination({ threadId: f.thread.id })).toEqual({
        kind: "team-unconfigured",
        activeTeamLaunch: null,
      });
      await f.sdk.save({
        projectId: f.projectId,
        definition: f.definition,
        expectedRevision: null,
      });
      await f.sdk.bind({
        projectId: f.projectId,
        teamId: f.definition.id,
        expectedRevision: null,
        expectedTeamRevision: 1,
      });
      const destination = await f.sdk.destination({ threadId: f.thread.id });
      expect(destination).toEqual({
        kind: "team",
        teamId: f.definition.id,
        name: f.definition.name,
        revision: 1,
        entryRoleId: "lead",
        activeTeamLaunch: null,
      });
      expect(JSON.stringify(destination)).not.toMatch(
        /team-rules|original-prompt|accountBindingId|roles/u,
      );
      harness.db
        .update(threads)
        .set({ executionKind: "provider" })
        .where(eq(threads.id, f.thread.id))
        .run();
      harness.db
        .update(agentTeams)
        .set({ archivedAt: Date.now() })
        .where(eq(agentTeams.id, f.definition.id))
        .run();
      expect(await f.sdk.destination({ threadId: f.thread.id })).toEqual({
        kind: "team-unconfigured",
        activeTeamLaunch: null,
      });
      harness.db
        .update(agentTeams)
        .set({ archivedAt: null })
        .where(eq(agentTeams.id, f.definition.id))
        .run();
      const accepted = harness.db.transaction((tx) =>
        acceptAgentTeamRequestInTransaction(tx, {
          projectId: f.projectId,
          originThreadId: f.thread.id,
          originRequestId: "destination-source",
          idempotencyKey: "destination-source",
          input: [{ type: "text", text: "source", mentions: [] }],
          permissionCeiling: "accept-edits",
        }),
      );
      const managed = seedThread(harness.deps, {
        projectId: f.projectId,
        environmentId: f.environment.id,
        providerId: "codex",
      });
      harness.db
        .insert(agentTeamTaskExecutions)
        .values({
          id: "destination-execution",
          taskId: accepted.task.id,
          attempt: 1,
          taskGeneration: accepted.task.generation,
          requestGeneration: accepted.request.generation,
          threadId: managed.id,
          queuedMessageId: "destination-queue",
          queuedContentHash: "a".repeat(64),
          createdAt: Date.now(),
        })
        .run();
      expect(await f.sdk.destination({ threadId: managed.id })).toEqual({
        kind: "provider",
        reason: "managed",
        activeTeamLaunch: null,
      });
      await expect(
        f.sdk.destination({ threadId: "missing-thread" }),
      ).rejects.toMatchObject({ status: 404 });
    });
  });
});

it("archives only an unbound current team through SDK while preserving accepted snapshots and rejecting other scopes", async () => {
  await withTestHarness(async (harness) => {
    const f = fixture(harness);
    await f.sdk.save({
      projectId: f.projectId,
      definition: f.definition,
      expectedRevision: null,
    });
    const binding = await f.sdk.bind({
      projectId: f.projectId,
      teamId: f.definition.id,
      expectedTeamRevision: 1,
      expectedRevision: null,
    });
    const accepted = harness.db.transaction((tx) =>
      acceptAgentTeamRequestInTransaction(tx, {
        projectId: f.projectId,
        originThreadId: f.thread.id,
        originRequestId: "archive-source",
        idempotencyKey: "archive-source",
        input: [{ type: "text", text: "preserved work", mentions: [] }],
        permissionCeiling: "accept-edits",
      }),
    );
    await expect(
      f.sdk.archive({
        projectId: f.projectId,
        teamId: f.definition.id,
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await f.sdk.bind({
      projectId: f.projectId,
      teamId: null,
      expectedTeamRevision: null,
      expectedRevision: binding!.revision,
    });
    await expect(
      f.sdk.archive({
        projectId: f.projectId,
        teamId: f.definition.id,
        expectedRevision: 2,
      }),
    ).rejects.toMatchObject({ status: 409 });
    const other = fixture(harness);
    await expect(
      f.sdk.archive({
        projectId: other.projectId,
        teamId: f.definition.id,
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ status: 404 });
    const denied = await harness.app.request(
      "/api/v1/projects/" +
        f.projectId +
        "/agent-teams/" +
        f.definition.id +
        "/archive",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-bb-gate-auth": "machine",
        },
        body: JSON.stringify({ expectedRevision: 1 }),
      },
    );
    expect(denied.status).toBe(403);
    expect(
      await f.sdk.archive({
        projectId: f.projectId,
        teamId: f.definition.id,
        expectedRevision: 1,
      }),
    ).toEqual({ teamId: f.definition.id, revision: 1, archived: true });
    expect((await f.sdk.list({ projectId: f.projectId })).teams).toEqual([]);
    expect(
      getAgentTeamRequest(harness.db, accepted.request.id)?.snapshot,
    ).toEqual(f.definition);
    expect(getAgentTeamRequest(harness.db, accepted.request.id)?.status).toBe(
      accepted.request.status,
    );
    await expect(
      f.sdk.get({ projectId: f.projectId, teamId: f.definition.id }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      f.sdk.archive({
        projectId: f.projectId,
        teamId: f.definition.id,
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
it("validates controller role authority on new saves while keeping old graph drafts readable", async () => {
  await withTestHarness(async (harness) => {
    const f = fixture(harness);
    const legacy = executableGraphDefinition(f);
    if (!("execution" in legacy)) throw new Error("Missing graph");
    const definition = agentTeamDefinitionSchema.parse({
      ...legacy,
      roles: [
        ...legacy.roles,
        { ...legacy.roles[0]!, id: "worker", kind: "worker", name: "Worker" },
      ],
      execution: {
        mode: "graph-v1",
        graph: {
          ...legacy.execution.graph,
          version: 2,
          nodes: [
            { id: "entry", roleId: "worker", kind: "controller" },
            { id: "stage", roleId: "lead", kind: "stage" },
          ],
          edges: [
            {
              id: "dispatch",
              producer: "controller-dispatch",
              from: { kind: "controller", nodeId: "entry" },
              to: { kind: "stage", nodeId: "stage" },
            },
          ],
          controllerPolicy: {
            dispatch: "explicit-command",
            arrival: "reuse-current-review",
            delegationAuthority: "accepted-request-ceiling",
            finalization: "same-review-or-explicit-final-input",
          },
        },
      },
    });
    await expect(
      f.sdk.save({
        projectId: f.projectId,
        definition,
        expectedRevision: null,
      }),
    ).rejects.toMatchObject({ status: 400, code: "agent_team_invalid" });
    saveAgentTeamDefinition(harness.db, { definition, expectedRevision: null });
    expect(
      await f.sdk.get({ projectId: f.projectId, teamId: definition.id }),
    ).toEqual(definition);
    expect((await f.sdk.list({ projectId: f.projectId })).teams).toEqual([
      definition,
    ]);
    if (!("execution" in definition)) throw new Error("Missing graph");
    const repaired = agentTeamDefinitionSchema.parse({
      ...definition,
      revision: 2,
      execution: {
        ...definition.execution,
        graph: {
          ...definition.execution.graph,
          nodes: [
            { id: "entry", roleId: "lead", kind: "controller" },
            { id: "stage", roleId: "worker", kind: "stage" },
          ],
        },
      },
    });
    expect(
      await f.sdk.save({
        projectId: f.projectId,
        definition: repaired,
        expectedRevision: 1,
      }),
    ).toEqual(repaired);
  });
});
