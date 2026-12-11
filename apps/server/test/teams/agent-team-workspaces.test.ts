import { eq } from "drizzle-orm";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { agentTeamGraphDecisions, agentTeamGraphScopes, environments, providerAccountBindings, getAgentTeamRequest,
  requireAgentTeamWorkspace, agentTeamWorkspaceCapacityWait, getAgentTeamRuntimeContext, threads, hosts, queuedThreadMessages,
  agentTeamRequests, saveAgentTeamDefinition, setProjectAgentTeam, createConnection, readThreadRunState } from "@bb/db";
import { agentTeamDefinitionSchema, turnScope } from "@bb/domain";
import { bootstrapAgentTeamControllerGraphChatLaunch } from "../../src/services/teams/agent-team-graph-launch.js";
import { agentTeamStopRecoverySweep } from "../../src/services/teams/agent-team-stop.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { regionsDefinition } from "../helpers/controller-regions-fixture.js";
import { seedEnvironment, seedThread } from "../helpers/seed.js";
import { admit, cleanupConnectedFixture, connectedToolResult, fixture, finish, installCapacity, noRootResult,
  parsedDispatch, post, recover, reportPage, requests, rpcFor, tool, until } from "../helpers/agent-team-fanout-connected.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

afterEach(cleanupConnectedFixture);

it("holds cold workspace ownership before a native request exists", async () => {
  await withTestHarness(async (harness) => {
    const state = await start(harness, "overlap");
    try {
      const owner = seedThread(harness.deps, { projectId: state.data.thread.projectId,
        environmentId: state.assigned.a!, providerId: "codex", status: "starting" });
      expect(requests(harness, owner.id)).toHaveLength(0);
      const members = await fork(harness, state);
      await until(harness, () => members.every((member) => {
        const row = harness.db.select().from(queuedThreadMessages).where(eq(queuedThreadMessages.threadId, member.targetThreadId)).get();
        return row?.waitingOn != null && JSON.parse(row.waitingOn).scope === "workspace";
      }));
      for (const member of members) {
        expect(requests(harness, member.targetThreadId)).toHaveLength(0);
        const queue = harness.db.select().from(queuedThreadMessages).where(eq(queuedThreadMessages.threadId, member.targetThreadId)).get()!;
        expect(JSON.parse(queue.waitingOn!)).toMatchObject({ kind: "team-capacity", scope: "workspace" });
      }
      harness.db.update(threads).set({ status: "idle" }).where(eq(threads.id, owner.id)).run();
      await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
      expect(members.filter((member) => requests(harness, member.targetThreadId).length === 1)).toHaveLength(1);
    } finally { state.rpc.unregister(); }
  });
}, 60_000);

it("rejects a missing role environment before request acceptance or inference", async () => {
  await withTestHarness(async (harness) => {
    expect(() => fixture(harness, 2, undefined, { regionDefinition: (bindingId, projectId) => {
      const d = regionsDefinition({ bindingId, projectId });
      return agentTeamDefinitionSchema.parse({ ...d, workspacePolicy: { version: 1, ownership: "exclusive-workspace",
        assignments: d.roles.map((role) => ({ roleId: role.id, environment: role.id === "chief"
          ? { type: "origin" } : { type: "reuse", environmentId: "missing-workspace" } })) } });
    } })).toThrow("Assigned workspace or host is unavailable");
    expect(harness.db.select().from(agentTeamRequests).all()).toEqual([]);
  });
});

it("retains accepted role workspaces after editing the team's current policy", async () => {
  await withTestHarness(async (harness) => {
    const { data, assigned } = setup(harness, "dedicated", true);
    const before = getAgentTeamRequest(harness.db, data.accepted.request.id)!;
    const d = data.definition;
    saveAgentTeamDefinition(harness.db, { expectedRevision: d.revision, definition: agentTeamDefinitionSchema.parse({
      ...d, revision: d.revision + 1, workspacePolicy: { version: 1, ownership: "exclusive-workspace",
        assignments: d.roles.map((role) => ({ roleId: role.id, environment: { type: "origin" } })) },
    }) });
    const after = getAgentTeamRequest(harness.db, data.accepted.request.id)!;
    expect(after.workspaceSnapshot).toEqual(before.workspaceSnapshot);
    expect(requireAgentTeamWorkspace(harness.db, after, "d").environmentId).toBe(assigned.d);
  });
});

it("keeps an overlapping ordinary writer queued through Stop ACK and server restart until actual terminal", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bb-workspace-lease-"));
  const path = join(directory, "state.sqlite");
  let saved: { state: Awaited<ReturnType<typeof start>>; ownerThreadId: string; contenderId: string } | undefined;
  try {
    await withTestHarness(async (harness) => {
      const state = await start(harness, "shared");
      const { data, rpc } = state;
      try {
        const members = await fork(harness, state);
        await until(harness, () => members.some((member) => requests(harness, member.targetThreadId).length === 1));
        const first = members.find((member) => requests(harness, member.targetThreadId).length === 1)!;
        await admit(harness, data, rpc, first.targetThreadId, "lease-holder");
        setProjectAgentTeam(harness.db, { projectId: data.thread.projectId, teamId: null, expectedRevision: 1 });
        const contender = await createThreadFromRequest(harness.deps, {
          projectId: data.thread.projectId, environment: { type: "reuse", environmentId: data.environment.id },
          providerId: "codex", accountBindingId: data.binding.id, model: "gpt-5", reasoningLevel: "medium",
          permissionMode: "accept-edits", serviceTier: "default",
          input: [{ type: "text", text: "Ordinary writer after owned lease", mentions: [] }],
          origin: null, startedOnBehalfOf: null,
        });
        await recover(harness);
        expect(requests(harness, contender.id)).toHaveLength(0);
        const response = await harness.app.request("/api/v1/threads/" + first.targetThreadId + "/stop", {
          method: "POST", headers: { "content-type": "application/json" }, body: "{}",
        });
        expect(response.status).toBe(200);
        expect(readThreadRunState(harness.db, first.targetThreadId).stop?.ackedAt).toEqual(expect.any(Number));
        await recover(harness);
        expect(requests(harness, contender.id)).toHaveLength(0);
        saved = { state, ownerThreadId: first.targetThreadId, contenderId: contender.id };
        await harness.db.$client.backup(path);
      } finally { rpc.unregister(); }
    });
    if (!saved) throw new Error("Missing durable workspace lease");
    const { state, ownerThreadId, contenderId } = saved;
    const db = createConnection(path);
    try {
      await withTestHarness({ database: db }, async (harness) => {
        await installCapacity(harness, state.data, 2, 2);
        const rpc = rpcFor(harness, state.data);
        try {
          await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await recover(harness);
          expect(requests(harness, contenderId)).toHaveLength(0);
          expect(rpc.requests.filter(({ command }) => command.type === "thread.start" || command.type === "turn.submit")).toEqual([]);
          await post(harness, state.data, ownerThreadId, [{ type: "turn/completed", threadId: ownerThreadId,
            providerThreadId: "native-" + ownerThreadId, scope: turnScope("lease-holder"), status: "interrupted" }]);
          await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
          await until(harness, () => requests(harness, contenderId).length === 1);
          await admit(harness, state.data, rpc, contenderId, "ordinary-writer");
          expect(requests(harness, contenderId)).toHaveLength(1);
          expect(rpc.requests.filter(({ command }) => command.type === "thread.start" && command.threadId === contenderId)).toHaveLength(1);
          noRootResult(harness, state.data);
        } finally { rpc.unregister(); }
      });
    } finally { db.$client.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 90_000);

function setup(harness: TestAppHarness, mode: "shared" | "split" | "overlap" | "dedicated", child = false) {
  const assigned: Record<string, string> = {};
  const data = fixture(harness, 2, undefined, { regionDefinition: (bindingId, projectId) => {
    const definition = regionsDefinition({ bindingId, projectId, child });
    const hostId = harness.db.select().from(providerAccountBindings).where(eq(providerAccountBindings.id, bindingId)).get()!.hostId;
    for (const roleId of mode === "shared" ? [] : mode === "dedicated" ? ["D", "s"] : ["A", "B"]) {
      const path = mode === "overlap" ? "/tmp/role-worktrees/shared" + (roleId === "B" ? "/nested" : "") : "/tmp/role-worktrees/" + roleId;
      const env = seedEnvironment(harness.deps, { projectId, hostId, path, branchName: "workspace/" + roleId, baseBranch: "main" });
      harness.db.update(environments).set({ isWorktree: true }).where(eq(environments.id, env.id)).run();
      assigned[roleId.toLowerCase()] = env.id;
    }
    return agentTeamDefinitionSchema.parse({ ...definition, workspacePolicy: { version: 1, ownership: "exclusive-workspace",
      assignments: definition.roles.map((role) => ({ roleId: role.id, environment: assigned[role.id]
        ? { type: "reuse", environmentId: assigned[role.id] } : { type: "origin" } })) } });
  } });
  return { data, assigned };
}
async function start(harness: TestAppHarness, mode: Parameters<typeof setup>[1], child = false) {
  const { data, assigned } = setup(harness, mode, child);
  const rpc = rpcFor(harness, data);
  await installCapacity(harness, data, 2, 2);
  const chief = bootstrapAgentTeamControllerGraphChatLaunch(harness.deps, { launchId: data.launchId!, compilerVersion: "controller-regions-v1" });
  await until(harness, () => requests(harness, chief.threadId).length === 1);
  await admit(harness, data, rpc, chief.threadId, "plan");
  parsedDispatch(await tool(harness, data, chief.threadId, "graph_dispatch",
    { edgeId: "dispatch", prompt: "WORKSPACE_SPEC" }, "dispatch", "plan"));
  await finish(harness, data, chief.threadId, "plan");
  const decision = (nodeId: string) => {
    const scope = harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, chief.scopeId)).get()!;
    const visit = scope.regionState!.visits.find((item) => item.nodeId === nodeId && item.phase === "open")!;
    return harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, visit.id)).get()!;
  };
  const d = decision("D");
  await until(harness, () => requests(harness, d.targetThreadId).length === 1);
  await admit(harness, data, rpc, d.targetThreadId, "work-D");
  return { data, assigned, rpc, chief, decision, d };
}
async function fork(harness: TestAppHarness, state: Awaited<ReturnType<typeof start>>) {
  const { data, rpc, chief, d } = state;
  await finish(harness, data, d.targetThreadId, "work-D", "RAW_D");
  await until(harness, () => requests(harness, chief.threadId).length === 2);
  await admit(harness, data, rpc, chief.threadId, "review-D");
  const raw = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results", {}, "read-D", "review-D"), reportPage).results[0]!;
  connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", { resultId: raw.id, verdict: "accepted", outcome: "success",
    evidence: { summary: "Checked D", references: [raw.id] } }, "verify-D", "review-D"), z.object({ verdict: z.literal("accepted") }));
  await finish(harness, data, chief.threadId, "review-D");
  return [state.decision("A"), state.decision("B")] as const;
}

it.each(["shared", "split", "overlap"] as const)("uses frozen %s workspaces and exclusive overlapping writer occupancy", async (mode) => {
  await withTestHarness(async (harness) => {
    const state = await start(harness, mode);
    const { data, rpc } = state;
    try {
      const members = await fork(harness, state);
      const expected = mode === "split" ? 2 : 1;
      await until(harness, () => members.filter((member) => requests(harness, member.targetThreadId).length === 1).length === expected);
      const active = members.filter((member) => requests(harness, member.targetThreadId).length === 1);
      expect(active).toHaveLength(expected);
      for (const [index, member] of active.entries()) {
        await admit(harness, data, rpc, member.targetThreadId, "member-" + index);
        const context = getAgentTeamRuntimeContext(harness.db, member.targetThreadId)!;
        const workspace = requireAgentTeamWorkspace(harness.db, context.request, context.task.roleId);
        expect(harness.db.select().from(threads).where(eq(threads.id, member.targetThreadId)).get()?.environmentId).toBe(workspace.environmentId);
        const native = rpc.requests.find(({ command }) => command.type === "thread.start" && command.threadId === member.targetThreadId)!.command;
        if (native.type !== "thread.start") throw new Error("Missing actual native start");
        expect(native.workspaceContext.workspacePath).toBe(mode === "shared" ? "/tmp/test-environment" : mode === "overlap"
          ? "/tmp/role-worktrees/shared" + (member.targetNodeId === "B" ? "/nested" : "") : "/tmp/role-worktrees/" + member.targetNodeId);
      }
      if (expected === 1) {
        const first = active[0]!, pending = members.find((item) => item.id !== first.id)!;
        await recover(harness);
        expect(requests(harness, pending.targetThreadId)).toHaveLength(0);
        const queue = harness.db.select().from(queuedThreadMessages).where(eq(queuedThreadMessages.threadId, pending.targetThreadId)).get()!;
        expect(JSON.parse(queue.waitingOn!)).toMatchObject({ kind: "team-capacity", scope: "workspace" });
        await finish(harness, data, first.targetThreadId, "member-0", "FIRST_RELEASED");
        await until(harness, () => requests(harness, pending.targetThreadId).length === 1 || requests(harness, state.chief.threadId).length === 3);
        if (requests(harness, pending.targetThreadId).length === 0) {
          await admit(harness, data, rpc, state.chief.threadId, "member-review");
          const raw = connectedToolResult(await tool(harness, data, state.chief.threadId, "managed_results", {}, "read-member", "member-review"), reportPage).results[0]!;
          connectedToolResult(await tool(harness, data, state.chief.threadId, "managed_verify", { resultId: raw.id,
            verdict: "accepted", outcome: "success", evidence: { summary: "Checked completed writer", references: [raw.id] } },
          "verify-member", "member-review"), z.object({ verdict: z.literal("accepted") }));
          await finish(harness, data, state.chief.threadId, "member-review");
        }
        await until(harness, () => requests(harness, pending.targetThreadId).length === 1);
      }
      const accepted = getAgentTeamRequest(harness.db, data.accepted.request.id)!;
      expect(accepted.workspaceSnapshot?.placements).toHaveLength(accepted.snapshot.roles.length);
      noRootResult(harness, data);
    } finally { rpc.unregister(); }
  });
}, 60_000);

it.each(["path", "detached"] as const)("keeps the original occupied workspace after %s drift", async (change) => {
  await withTestHarness(async (harness) => {
    const state = await start(harness, "dedicated", true);
    try {
      const env = seedEnvironment(harness.deps, { projectId: state.data.thread.projectId,
        hostId: state.data.host.id, path: "/tmp/role-worktrees/D/nested" });
      const contender = seedThread(harness.deps, { projectId: state.data.thread.projectId,
        environmentId: env.id, providerId: "codex", status: "pending" });
      expect(agentTeamWorkspaceCapacityWait(harness.db, contender.id)).toBe(true);
      if (change === "path") harness.db.update(environments).set({ path: "/tmp/replaced" }).where(eq(environments.id, state.assigned.d!)).run();
      else harness.db.update(threads).set({ environmentId: null }).where(eq(threads.id, state.d.targetThreadId)).run();
      expect(() => getAgentTeamRuntimeContext(harness.db, state.d.targetThreadId)).toThrow();
      expect(agentTeamWorkspaceCapacityWait(harness.db, contender.id)).toBe(true);
      expect(requests(harness, state.d.targetThreadId)).toHaveLength(1);
      expect(requests(harness, contender.id)).toHaveLength(0);
    } finally { state.rpc.unregister(); }
  });
}, 60_000);

it.each(["path", "branch", "worktree", "attempt", "host", "retired"] as const)("rejects %s drift of an accepted dedicated workspace", async (change) => {
  await withTestHarness(async (harness) => {
    const state = await start(harness, "dedicated", true);
    try {
      const envId = state.assigned.d!;
      const request = getAgentTeamRequest(harness.db, state.data.accepted.request.id)!;
      const env = harness.db.select().from(environments).where(eq(environments.id, envId)).get()!;
      if (change === "path") harness.db.update(environments).set({ path: "/tmp/substituted" }).where(eq(environments.id, envId)).run();
      if (change === "branch") harness.db.update(environments).set({ branchName: "other" }).where(eq(environments.id, envId)).run();
      if (change === "worktree") harness.db.update(environments).set({ isWorktree: false }).where(eq(environments.id, envId)).run();
      if (change === "attempt") harness.db.update(environments).set({ attempt: env.attempt + 1 }).where(eq(environments.id, envId)).run();
      if (change === "host") harness.db.update(hosts).set({ phase: "removing" }).where(eq(hosts.id, state.data.host.id)).run();
      if (change === "retired") harness.db.update(environments).set({ retireAt: Date.now() }).where(eq(environments.id, envId)).run();
      expect(() => requireAgentTeamWorkspace(harness.db, request, "d")).toThrow();
      expect(() => getAgentTeamRuntimeContext(harness.db, state.d.targetThreadId)).toThrow();
    } finally { state.rpc.unregister(); }
  });
}, 60_000);

it("routes a managed descendant to its own accepted worktree and keeps the original stage placement", async () => {
  await withTestHarness(async (harness) => {
    const state = await start(harness, "dedicated", true);
    const { data, rpc, d } = state;
    try {
      const child = connectedToolResult(await tool(harness, data, d.targetThreadId, "managed_delegate", { roleId: "s", prompt: "Child in assigned worktree" },
        "delegate-s", "work-D"), z.object({ taskId: z.string(), threadId: z.string() }));
      connectedToolResult(await tool(harness, data, d.targetThreadId, "managed_yield", { awaitedTaskIds: [child.taskId] },
        "yield-s", "work-D"), z.object({}));
      await finish(harness, data, d.targetThreadId, "work-D");
      await until(harness, () => requests(harness, child.threadId).length === 1);
      await admit(harness, data, rpc, child.threadId, "work-S");
      expect(harness.db.select().from(threads).where(eq(threads.id, child.threadId)).get()?.environmentId).toBe(state.assigned.s);
      expect(harness.db.select().from(threads).where(eq(threads.id, d.targetThreadId)).get()?.environmentId).toBe(state.assigned.d);
      const childNative = rpc.requests.find(({ command }) => command.type === "thread.start" && command.threadId === child.threadId)!.command;
      if (childNative.type !== "thread.start") throw new Error("Missing child native start");
      expect(childNative.workspaceContext.workspacePath).toBe("/tmp/role-worktrees/s");
      const stopped = await harness.app.request("/api/v1/threads/" + child.threadId + "/stop", {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
      });
      expect(stopped.status).toBe(200);
      await post(harness, data, child.threadId, [{ type: "turn/completed", threadId: child.threadId,
        providerThreadId: "native-" + child.threadId, scope: turnScope("work-S"), status: "interrupted" }]);
      await agentTeamStopRecoverySweep(harness.deps).run(harness.deps, Date.now());
      await recover(harness);
      noRootResult(harness, data);
    } finally { rpc.unregister(); }
  });
}, 60_000);
