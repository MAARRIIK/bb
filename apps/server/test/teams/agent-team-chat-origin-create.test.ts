import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { installFakeEnvironmentProvider } from "../helpers/environment-provider.js";
import { getThreadProvisionContext } from "../../src/services/threads/thread-startup-store.js";
import {
  agentTeamChatIntents,
  agentTeams,
  createConnection,
  createThreadSection,
  deleteThreadSection,
  getAgentTeamChatIntent,
  getAppSettings,
  getThread,
  listQueuedThreadMessages,
  projectAgentTeamBindings,
  saveAgentTeamDefinition,
  setAppSettings,
  setProjectAgentTeam,
  threadMessageMutations,
  upsertProjectExecutionDefaults,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import {
  agentTeamDefinitionSchema,
  threadSchema,
  type PromptInput,
} from "@bb/domain";
import { seedProviderTransitionInput } from "../helpers/provider-transitions.js";
import {
  createTestAppHarness,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import { textInput } from "../helpers/prompt-input.js";
import { readJson } from "../helpers/json.js";

function fixture(harness: TestAppHarness) {
  const data = seedProviderTransitionInput(harness);
  const definition = agentTeamDefinitionSchema.parse({
    id: "chat-origin-create-team",
    name: "Captured create team",
    projectId: data.thread.projectId,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "Frozen team rules", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 1, maxDepth: 0 },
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
          systemPrompt: "Frozen lead",
          rules: "Frozen role",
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
  saveAgentTeamDefinition(harness.db, { definition, expectedRevision: null });
  setProjectAgentTeam(harness.db, {
    projectId: data.thread.projectId,
    teamId: definition.id,
    expectedRevision: null,
  });
  const request = {
    projectId: data.thread.projectId,
    origin: "sdk" as const,
    clientMutationId: "origin-create-mutation",
    clientMessageId: "origin-create-message",
    input: textInput("Visible scheduled objective"),
    environment: { type: "reuse" as const, environmentId: data.environment.id },
    sendAt: Date.now() + 3_600_000,
  };
  return { ...data, definition, request };
}

function create(
  harness: TestAppHarness,
  request: object,
  headers?: Record<string, string>,
) {
  return harness.app.request("/api/v1/threads", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(request),
  });
}

function intentFor(harness: TestAppHarness, threadId: string) {
  const row = harness.db
    .select()
    .from(agentTeamChatIntents)
    .where(eq(agentTeamChatIntents.originThreadId, threadId))
    .get();
  if (row === undefined)
    throw new Error("Expected a captured team chat intent");
  return row;
}

const PLUGIN_ID = "origin-create-mentions";
async function installMentions(harness: TestAppHarness, failing: boolean) {
  const root = join(
    harness.config.dataDir,
    "fixtures",
    "bb-plugin-" + PLUGIN_ID,
  );
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "bb-plugin-" + PLUGIN_ID,
      version: "0.1.0",
      bb: {
        name: "Create mention fixture",
        description: "Local create mention fixture",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(
    join(root, "server.ts"),
    `
import type { BbPluginApi } from "@get-bb/plugin-sdk";
export default function plugin(bb: BbPluginApi) {
  let count = 0;
  bb.ui.registerMentionProvider({ id: "issues", label: "Issues", async search() { return []; }, async resolve() { count += 1; ${failing ? 'throw new Error("fixture resolver failed");' : 'return { context: "PRIVATE_CONTEXT_" + count };'} } });
  bb.http.route("GET", "/count", context => context.json({ count }));
}
`,
  );
  const installed = await harness.pluginService.installPath(root);
  expect(installed.statusDetail).toBeNull();
  expect(installed.status).toBe("running");
}
function mentionedInput(): PromptInput[] {
  return [
    {
      type: "text",
      text: "Review @ISS-42",
      mentions: [
        {
          start: 7,
          end: 14,
          resource: {
            kind: "plugin",
            pluginId: PLUGIN_ID,
            itemId: "issues:ISS-42",
            label: "ISS-42",
          },
        },
      ],
    },
  ];
}
async function mentionCount(harness: TestAppHarness) {
  const response = await harness.app.request(
    `/api/v1/plugins/${PLUGIN_ID}/http/count`,
  );
  expect(response.status).toBe(200);
  return readJson(response);
}

describe("ordinary project team chat creation", () => {
  it("captures a scheduled origin with frozen entry metadata and no native catalog, session or turn", async () => {
    await withTestHarness(
      { seedFirstPartyProviders: false },
      async (harness) => {
        const data = fixture(harness);
        const response = await create(harness, data.request);
        expect(
          response.status,
          JSON.stringify(await readJson(response.clone())),
        ).toBe(201);
        const thread = threadSchema.parse(await readJson(response));
        expect(thread.executionKind).toBe("team-origin");
        expect(thread.providerId).toBe("codex");
        expect(getThread(harness.db, thread.id)?.providerSessionId).toBeNull();
        expect(getThread(harness.db, thread.id)?.modelOverride).toBeNull();
        const intent = intentFor(harness, thread.id);
        expect(intent.snapshot).toEqual(data.definition);
        expect(intent.originHostId).toBe(data.host.id);
        expect(intent.preparationState).toBe("prepared");
        const queued = listQueuedThreadMessages(harness.db, thread.id);
        expect(queued).toHaveLength(1);
        expect(queued[0]).toMatchObject({
          targetKind: "team",
          providerSessionId: null,
          sendAt: data.request.sendAt,
          waitingOn: JSON.stringify({ kind: "time" }),
        });
        expect(
          listEvents(harness.db, { threadId: thread.id }).filter(
            (event) =>
              event.type.startsWith("client/turn/") ||
              event.type === "client/thread/start",
          ),
        ).toEqual([]);
      },
    );
  });

  it("returns the same captured origin to concurrent creates before their first callback", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      await installMentions(harness, false);
      const request = { ...data.request, input: mentionedInput() };
      const [first, second] = await Promise.all([
        create(harness, request),
        create(harness, request),
      ]);
      expect(first.status, JSON.stringify(await readJson(first.clone()))).toBe(
        201,
      );
      expect(
        second.status,
        JSON.stringify(await readJson(second.clone())),
      ).toBe(201);
      expect(threadSchema.parse(await readJson(first)).id).toBe(
        threadSchema.parse(await readJson(second)).id,
      );
      expect(await mentionCount(harness)).toEqual({ count: 1 });
      expect(harness.db.select().from(agentTeamChatIntents).all()).toHaveLength(
        1,
      );
      expect(
        harness.db.select().from(threadMessageMutations).all(),
      ).toHaveLength(1);
    });
  });

  it("replays before changed team, deleted section and current execution or language defaults", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const section = createThreadSection(harness.db, harness.hub, {
        name: "Original create section",
      }).section;
      const request = { ...data.request, sectionId: section.id };
      const first = await create(harness, request);
      expect(first.status).toBe(201);
      const thread = threadSchema.parse(await readJson(first));
      deleteThreadSection(harness.db, harness.hub, { id: section.id });
      harness.db
        .delete(projectAgentTeamBindings)
        .where(eq(projectAgentTeamBindings.projectId, data.request.projectId))
        .run();
      harness.db
        .update(agentTeams)
        .set({ archivedAt: Date.now() })
        .where(eq(agentTeams.id, data.definition.id))
        .run();
      upsertProjectExecutionDefaults(harness.db, {
        projectId: data.request.projectId,
        providerId: "different-provider",
        model: "different-model",
        reasoningLevel: "high",
        permissionMode: "full",
        serviceTier: "default",
      });
      setAppSettings(harness.db, {
        ...getAppSettings(harness.db),
        interfaceLanguage: "ru",
        responseLanguage: "ru",
      });
      const duplicate = await create(harness, request);
      expect(
        duplicate.status,
        JSON.stringify(await readJson(duplicate.clone())),
      ).toBe(201);
      expect(threadSchema.parse(await readJson(duplicate)).id).toBe(thread.id);
      expect(
        harness.db.select().from(threadMessageMutations).all(),
      ).toHaveLength(1);
      expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(1);
      const changed = await create(harness, {
        ...request,
        title: "Changed accepted source",
      });
      expect(changed.status).toBe(409);
      expect(
        getAgentTeamChatIntent(harness.db, intentFor(harness, thread.id).id)
          ?.sourceInput,
      ).toEqual(data.request.input);
    });
  });

  it.each([false, true])(
    "runs the actual mention resolver once across accepted create and replay, failing=%s",
    async (failing) => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        await installMentions(harness, failing);
        const request = { ...data.request, input: mentionedInput() };
        const first = await create(harness, request);
        expect(first.status).toBe(201);
        const thread = threadSchema.parse(await readJson(first));
        const intent = intentFor(harness, thread.id);
        expect(intent.preparationState).toBe(failing ? "failed" : "prepared");
        expect(intent.sourceInput).toEqual(request.input);
        expect(await mentionCount(harness)).toEqual({ count: 1 });
        const replay = await create(harness, request);
        expect(replay.status).toBe(201);
        expect(threadSchema.parse(await readJson(replay)).id).toBe(thread.id);
        expect(await mentionCount(harness)).toEqual({ count: 1 });
        expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(1);
      });
    },
  );

  it("reopens SQLite and replays without a current host, provider or attached team", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bb-team-create-restart-"));
    const databasePath = join(directory, "reopened.sqlite");
    const first = await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const response = await create(harness, data.request);
      expect(
        response.status,
        JSON.stringify(await readJson(response.clone())),
      ).toBe(201);
      const thread = threadSchema.parse(await readJson(response));
      await writeFile(databasePath, harness.db.$client.serialize());
      return { request: data.request, threadId: thread.id };
    });
    const database = createConnection(databasePath);
    const restarted = await createTestAppHarness({
      database,
      seedFirstPartyProviders: false,
    });
    try {
      database.delete(projectAgentTeamBindings).run();
      const replay = await create(restarted, first.request);
      expect(replay.status).toBe(201);
      expect(threadSchema.parse(await readJson(replay)).id).toBe(
        first.threadId,
      );
      expect(getThread(database, first.threadId)?.providerSessionId).toBeNull();
      expect(database.$client.pragma("foreign_key_check")).toEqual([]);
    } finally {
      await restarted.cleanup();
      database.$client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects missing identities and unsupported new-machine placement without native fallback", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      const {
        clientMessageId: _message,
        clientMutationId: _mutation,
        ...legacy
      } = data.request;
      expect((await create(harness, legacy)).status).toBe(400);
      expect(
        (
          await create(harness, {
            ...data.request,
            providerId: "not-a-registered-provider",
            model: "not-a-native-model",
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await create(harness, {
            ...data.request,
            senderThreadId: data.thread.id,
          })
        ).status,
      ).toBe(409);
      const response = await create(harness, {
        ...data.request,
        environment: {
          type: "provider",
          environmentProviderId: "project-checkout",
          machine: {
            type: "new",
            machineProviderId: "test-machine",
            inputs: null,
          },
          inputs: { path: "/tmp/team-create-new-machine" },
        },
      });
      expect(response.status).toBe(409);
      expect(harness.db.select().from(agentTeamChatIntents).all()).toEqual([]);
      expect(harness.db.select().from(threadMessageMutations).all()).toEqual(
        [],
      );
    });
  });
});

describe("captured origin environment provisioning", () => {
  it.each(["host", "provider"] as const)(
    "captures source and environment-only startup before %s placement callbacks",
    async (environmentKind) => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        let validations = 0;
        const provider = installFakeEnvironmentProvider({
          id: "project-checkout",
          pluginId: "team-create-environment",
          displayName: "Captured environment",
          requires: {
            projectCheckout: true,
            gitCheckout: false,
            gitRemote: false,
            projectless: false,
          },
          inputs: z.object({ path: z.string() }),
          validate: () => {
            validations += 1;
            const captured = harness.db
              .select()
              .from(agentTeamChatIntents)
              .all();
            expect(captured).toHaveLength(1);
            const origin = captured[0];
            if (origin === undefined)
              throw new Error(
                "Missing captured source before placement validation",
              );
            expect(
              getThreadProvisionContext(harness.db, origin.originThreadId)
                ?.request,
            ).toMatchObject({
              execution: null,
              input: [],
              seedWithoutRun: true,
              fork: null,
            });
            expect(
              harness.db.select().from(threadMessageMutations).all(),
            ).toHaveLength(1);
            return { action: "accept" };
          },
          decide: () => ({
            action: "reject",
            message: "Fixture stops after captured placement callback",
          }),
        });
        const path = "/tmp/team-origin-captured-environment";
        const environment =
          environmentKind === "host"
            ? {
                type: "host",
                hostId: data.host.id,
                workspace: { type: "unmanaged", path },
              }
            : {
                type: "provider",
                environmentProviderId: "project-checkout",
                machine: { type: "existing", hostId: data.host.id },
                inputs: { path },
              };
        const response = await create(harness, {
          ...data.request,
          environment,
        });
        expect(
          response.status,
          JSON.stringify(await readJson(response.clone())),
        ).toBe(201);
        const thread = threadSchema.parse(await readJson(response));
        await provider.waitForProvision();
        expect(validations).toBe(1);
        expect(
          intentFor(harness, thread.id).originEnvironmentIntent,
        ).toMatchObject({
          type: "provider",
          selectionResolved: false,
          machine: { type: "existing", hostId: data.host.id },
        });
        expect(getThread(harness.db, thread.id)?.providerSessionId).toBeNull();
        expect(
          listEvents(harness.db, { threadId: thread.id }).filter(
            (event) =>
              event.type.startsWith("client/turn/") ||
              event.type === "client/thread/start",
          ),
        ).toEqual([]);
      });
    },
  );
});

describe("ordinary provider create mutation receipts", () => {
  it.each([false, true])(
    "replays a native immediate=%s first create without another queue or native request",
    async (immediateDispatch) => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        harness.db
          .delete(projectAgentTeamBindings)
          .where(eq(projectAgentTeamBindings.projectId, data.request.projectId))
          .run();
        const { sendAt: _scheduled, ...immediate } = data.request;
        const request = {
          ...(immediateDispatch ? immediate : data.request),
          providerId: "codex",
          model: "gpt-5",
          reasoningLevel: "medium",
          permissionMode: "accept-edits",
          input: data.request.input,
        };
        const response = await create(harness, request);
        expect(
          response.status,
          JSON.stringify(await readJson(response.clone())),
        ).toBe(201);
        const thread = threadSchema.parse(await readJson(response));
        const before = listEvents(harness.db, { threadId: thread.id }).map(
          (event) => ({ type: event.type, data: event.data }),
        );
        const duplicate = await create(harness, request);
        expect(
          duplicate.status,
          JSON.stringify(await readJson(duplicate.clone())),
        ).toBe(201);
        expect(threadSchema.parse(await readJson(duplicate)).id).toBe(
          thread.id,
        );
        const mutations = harness.db
          .select()
          .from(threadMessageMutations)
          .all();
        expect(mutations).toHaveLength(1);
        expect(mutations[0]).toMatchObject({
          targetKind: "provider",
          reservationState: "committed",
          threadId: thread.id,
        });
        expect(
          mutations[0]?.nativeRequestId !== null ||
            mutations[0]?.queuedMessageId !== null,
        ).toBe(true);
        expect(
          listEvents(harness.db, { threadId: thread.id }).filter(
            (event) => event.type === "client/turn/requested",
          ),
        ).toHaveLength(immediateDispatch ? 1 : 0);
        expect(listQueuedThreadMessages(harness.db, thread.id)).toHaveLength(
          immediateDispatch ? 0 : 1,
        );
        expect(
          listEvents(harness.db, { threadId: thread.id })
            .filter((event) => event.type.startsWith("client/"))
            .map((event) => ({ type: event.type, data: event.data })),
        ).toEqual(before.filter((event) => event.type.startsWith("client/")));
      });
    },
  );

  it("retains uncertainty when the actual native mention callback fails and cannot execute it on replay", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      harness.db
        .delete(projectAgentTeamBindings)
        .where(eq(projectAgentTeamBindings.projectId, data.request.projectId))
        .run();
      await installMentions(harness, true);
      const request = {
        ...data.request,
        providerId: "codex",
        model: "gpt-5",
        input: mentionedInput(),
      };
      const first = await create(harness, request);
      expect(first.status, JSON.stringify(await readJson(first.clone()))).toBe(
        422,
      );
      expect(await mentionCount(harness)).toEqual({ count: 1 });
      const duplicate = await create(harness, request);
      expect(duplicate.status).toBe(409);
      expect(await mentionCount(harness)).toEqual({ count: 1 });
      expect(
        harness.db.select().from(threadMessageMutations).all(),
      ).toMatchObject([
        {
          targetKind: "provider",
          reservationState: "uncertain",
          reservationUncertainty: "failed",
        },
      ]);
    });
  });
});
