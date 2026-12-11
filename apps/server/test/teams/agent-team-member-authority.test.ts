import { eq } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import {
  agentTeamGraphDecisions, agentTeamGraphScopes, agentTeamOriginDeliveries, agentTeamRequests,
  agentTeamTaskExecutions, agentTeamTaskResults, agentTeamTasks, hashAgentTeamGraphPayload, saveAgentTeamDefinition,
} from "@bb/db";
import { AGENT_TEAM_RESULT_OPERATION, turnScope } from "@bb/domain";
import { listEvents } from "@bb/db/testing";
import {
  admit, begin, cleanupConnectedFixture, connectedToolResult, finish, noRootResult, post, recover,
  reportPage, requests, tool, until, type Fixture,
} from "../helpers/agent-team-fanout-connected.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

afterEach(cleanupConnectedFixture);

function scope(harness: TestAppHarness, scopeId: string) {
  const row = harness.db.select().from(agentTeamGraphScopes).where(eq(agentTeamGraphScopes.id, scopeId)).get();
  if (!row?.fanoutState) throw new Error("Missing actual fanout scope");
  return row;
}
function decision(harness: TestAppHarness, id: string) {
  const row = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, id)).get();
  if (!row) throw new Error("Missing actual decision");
  return row;
}
async function raw(harness: TestAppHarness, data: Fixture, chiefId: string, turn: string, output: string) {
  const page = connectedToolResult(await tool(harness, data, chiefId, "managed_results", {}, turn + "-results", turn), reportPage);
  const row = page.results.find((item) => item.output === output);
  if (!row) throw new Error("Missing exact raw output");
  expect(row.verdict).toBe("unverified");
  return row;
}
const disposition = z.object({
  verdict: z.enum(["accepted", "rejected"]),
  fanoutDisposition: z.object({ kind: z.string(), targetDecisionId: z.string().optional(),
    exhaustion: z.object({ reasons: z.array(z.string()) }).optional() }).passthrough(),
});
function args(resultId: string, rejected: boolean) {
  return { resultId, verdict: rejected ? "rejected" : "accepted", ...(rejected ? {} : { outcome: "success" }),
    evidence: { summary: "Exact member business review", references: ["checked-member"] } };
}

it.each(["accepted", "exhausted", "control-budget"])("isolates reworked A and B tokens with replay and %s completion", async (mode) => {
  await withTestHarness(async (harness) => {
    const { data, rpc, chief, members } = await begin(harness, 2, 2, 2, { reworks: 1, controlTurns: mode === "control-budget" ? 5 : 6 });
    try {
      const a = members.find((member) => member.targetNodeId === "A");
      const b = members.find((member) => member.targetNodeId === "B");
      if (!a || !b) throw new Error("Missing actual fork");
      const requestSnapshot = hashAgentTeamGraphPayload(data.accepted.request.snapshot);
      await finish(harness, data, chief.threadId, "C-produce");
      await until(harness, () => members.every((member) => requests(harness, member.targetThreadId).length === 1));
      await admit(harness, data, rpc, a.targetThreadId, "A1");
      await admit(harness, data, rpc, b.targetThreadId, "B1");
      await finish(harness, data, a.targetThreadId, "A1", "A1 raw needs rework");
      await until(harness, () => requests(harness, chief.threadId).length === 3);
      await admit(harness, data, rpc, chief.threadId, "review-A1");
      const a1Raw = await raw(harness, data, chief.threadId, "review-A1", "A1 raw needs rework");
      const before = scope(harness, chief.scopeId);
      const protectedTokens = before.fanoutState!.tokens.filter((token) =>
        token.spec.kind === "final" || token.spec.kind === "review" && token.spec.branchRootDecisionId === b.id);
      const rejected = args(a1Raw.id, true);
      const tasksBeforeRejection = harness.db.select().from(agentTeamTasks).all();
      const reserved = connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify",
        rejected, "reject-A1", "review-A1"), disposition);
      if (mode === "control-budget") {
        expect(reserved.fanoutDisposition.kind).toBe("exhausted");
        expect(reserved.fanoutDisposition.exhaustion?.reasons).toContain("control-turns");
        expect(harness.db.select().from(agentTeamTasks).all()).toEqual(tasksBeforeRejection.map((task) =>
          task.id === a.targetTaskId ? { ...task, status: "failed", updatedAt: expect.any(Number) } : task));
        for (const token of protectedTokens)
          expect(scope(harness, chief.scopeId).fanoutState!.tokens.find((entry) => entry.spec.tokenKey === token.spec.tokenKey)).toEqual(token);
        noRootResult(harness, data);
        return;
      }
      expect(reserved.fanoutDisposition.kind).toBe("rework-reserved");
      if (!reserved.fanoutDisposition.targetDecisionId) throw new Error("Missing rework target");
      const a2 = decision(harness, reserved.fanoutDisposition.targetDecisionId);
      expect(a2).toMatchObject({ branchRootDecisionId: a.id, targetNodeId: "A", sourceResultId: a1Raw.id,
        branchProvenance: a.branchProvenance, state: "reserved", capacityState: "dormant" });
      const committed = scope(harness, chief.scopeId);
      const tasksBeforeReplay = harness.db.select().from(agentTeamTasks).all();
      const replay = connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify",
        rejected, "reject-A1-new-call", "review-A1"), disposition);
      expect(replay).toEqual(reserved);
      expect(scope(harness, chief.scopeId)).toEqual(committed);
      expect(harness.db.select().from(agentTeamTasks).all()).toEqual(tasksBeforeReplay);
      for (const token of protectedTokens)
        expect(committed.fanoutState!.tokens.find((entry) => entry.spec.tokenKey === token.spec.tokenKey)).toEqual(token);
      expect(requests(harness, a2.targetThreadId)).toHaveLength(0);
      noRootResult(harness, data);
      const saved = data.accepted.request.snapshot;
      saveAgentTeamDefinition(harness.db, { definition: { ...saved, revision: saved.revision + 1,
        roles: saved.roles.map((role) => ({ ...role, instructions: { ...role.instructions,
          rules: "CHANGED_AFTER_ACCEPTANCE", revision: role.instructions.revision + 1 } })) }, expectedRevision: saved.revision });
      await finish(harness, data, chief.threadId, "review-A1");
      await until(harness, () => requests(harness, a2.targetThreadId).length === 1);
      await admit(harness, data, rpc, a2.targetThreadId, "A2");
      expect(hashAgentTeamGraphPayload(harness.db.select().from(agentTeamRequests)
        .where(eq(agentTeamRequests.id, data.accepted.request.id)).get()!.snapshot)).toBe(requestSnapshot);
      const started = rpc.requests.find(({ command }) => command.type === "thread.start" && command.threadId === a2.targetThreadId);
      expect(JSON.stringify(started)).toContain("RULE_auditor");
      expect(JSON.stringify(started)).not.toContain("CHANGED_AFTER_ACCEPTANCE");
      await finish(harness, data, a2.targetThreadId, "A2", "A2 exact raw");
      await until(harness, () => requests(harness, chief.threadId).length === 4);
      await admit(harness, data, rpc, chief.threadId, "review-A2");
      const a2Raw = await raw(harness, data, chief.threadId, "review-A2", "A2 exact raw");
      const currentScope = scope(harness, chief.scopeId);
      const review = harness.db.select().from(agentTeamGraphDecisions)
        .where(eq(agentTeamGraphDecisions.targetInputId, currentScope.currentControlInputId!)).get();
      const lease = review?.admissionLease;
      const owned = currentScope.fanoutState!.tokens.find((token) => token.spec.kind === "review" && token.spec.stageDecisionId === a2.id);
      const sibling = currentScope.fanoutState!.tokens.find((token) => token.spec.kind === "review" && token.spec.stageDecisionId === b.id);
      if (!review || lease?.intent.kind !== "review" || !lease.admission || owned?.state !== "consumed" || sibling?.state !== "reserved")
        throw new Error("Missing actual A2/B token authority");
      const forgedIntent = { ...lease.intent, tokenKey: sibling.spec.tokenKey };
      harness.db.update(agentTeamGraphScopes).set({ fanoutState: {
        ...currentScope.fanoutState!, tokens: currentScope.fanoutState!.tokens.map((token) =>
          token.spec.tokenKey === owned.spec.tokenKey ? { spec: token.spec, state: "reserved", binding: null } :
          token.spec.tokenKey === sibling.spec.tokenKey ? { spec: token.spec, state: "consumed", admission: owned.admission } : token),
      } }).where(eq(agentTeamGraphScopes.id, chief.scopeId)).run();
      harness.db.update(agentTeamGraphDecisions).set({ admissionLease: { ...lease, intent: forgedIntent,
        intentHash: hashAgentTeamGraphPayload({ domain: "agent-team-fanout-activation-intent", version: 1, intent: forgedIntent }),
      } }).where(eq(agentTeamGraphDecisions.id, review.id)).run();
      const corrupted = scope(harness, chief.scopeId);
      const tasksBeforeFault = harness.db.select().from(agentTeamTasks).all();
      const outcome = args(a2Raw.id, mode === "exhausted");
      expect((await tool(harness, data, chief.threadId, "managed_verify", outcome, "foreign-B-token", "review-A2")).success).toBe(false);
      expect(scope(harness, chief.scopeId)).toEqual(corrupted);
      expect(harness.db.select().from(agentTeamTasks).all()).toEqual(tasksBeforeFault);
      expect(harness.db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.id, a2Raw.id)).get()?.verdict).toBe("unverified");
      harness.db.update(agentTeamGraphScopes).set({ fanoutState: currentScope.fanoutState }).where(eq(agentTeamGraphScopes.id, chief.scopeId)).run();
      harness.db.update(agentTeamGraphDecisions).set({ admissionLease: lease }).where(eq(agentTeamGraphDecisions.id, review.id)).run();
      const verified = connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", outcome, "owned-A2-token", "review-A2"), disposition);
      expect(verified.fanoutDisposition.kind).toBe(mode === "accepted" ? "branch-arrived" : "exhausted");
      if (mode === "exhausted") {
        expect(verified.fanoutDisposition.exhaustion?.reasons).toContain("reworks-per-branch");
        expect(harness.db.select().from(agentTeamTasks).all()).toEqual(tasksBeforeFault.map((task) =>
          task.id === a2.targetTaskId ? { ...task, status: "failed", updatedAt: expect.any(Number) } : task));
        for (const token of protectedTokens)
          expect(scope(harness, chief.scopeId).fanoutState!.tokens.find((entry) => entry.spec.tokenKey === token.spec.tokenKey)).toEqual(token);
        noRootResult(harness, data);
        return;
      }
      await finish(harness, data, chief.threadId, "review-A2");
      await finish(harness, data, b.targetThreadId, "B1", "B exact raw");
      await until(harness, () => requests(harness, chief.threadId).length === 5);
      await admit(harness, data, rpc, chief.threadId, "review-B");
      const bRaw = await raw(harness, data, chief.threadId, "review-B", "B exact raw");
      connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", args(bRaw.id, false), "accept-B", "review-B"), disposition);
      noRootResult(harness, data);
      await finish(harness, data, chief.threadId, "review-B");
      await until(harness, () => requests(harness, chief.threadId).length === 6);
      await admit(harness, data, rpc, chief.threadId, "final");
      const finalScope = scope(harness, chief.scopeId);
      expect(finalScope.controlTurnCount).toBe(6);
      const finals = harness.db.select().from(agentTeamGraphDecisions).all().filter((row) => row.kind === "finalize");
      expect(finals).toHaveLength(1);
      const finalDecision = finals[0]!;
      const finalLease = finalDecision.admissionLease;
      const finalToken = finalScope.fanoutState!.tokens.find((token) => token.spec.kind === "final");
      const bToken = finalScope.fanoutState!.tokens.find((token) => token.spec.kind === "review" && token.spec.branchRootDecisionId === b.id);
      if (finalLease?.intent.kind !== "final" || finalToken?.state !== "consumed" || bToken?.state !== "consumed" ||
        finalToken.admission.kind !== "control" || bToken.admission.kind !== "control")
        throw new Error("Missing actual final/B admissions");
      const finalAdmission = finalToken.admission;
      const bAdmission = bToken.admission;
      const foreignFinalIntent = { ...finalLease.intent, tokenKey: bToken.spec.tokenKey };
      harness.db.update(agentTeamGraphScopes).set({ fanoutState: { ...finalScope.fanoutState!,
        tokens: finalScope.fanoutState!.tokens.map((token) => token.spec.tokenKey === finalToken.spec.tokenKey
          ? { spec: token.spec, state: "consumed", admission: { ...bAdmission, branchEpoch: null } }
          : token.spec.tokenKey === bToken.spec.tokenKey
            ? { spec: token.spec, state: "consumed", admission: { ...finalAdmission, branchEpoch: bToken.spec.branchEpoch } } : token),
      } }).where(eq(agentTeamGraphScopes.id, chief.scopeId)).run();
      harness.db.update(agentTeamGraphDecisions).set({ admissionLease: { ...finalLease, intent: foreignFinalIntent,
        intentHash: hashAgentTeamGraphPayload({ domain: "agent-team-fanout-activation-intent", version: 1, intent: foreignFinalIntent }),
      } }).where(eq(agentTeamGraphDecisions.id, finalDecision.id)).run();
      const corruptedFinal = scope(harness, chief.scopeId);
      expect((await tool(harness, data, chief.threadId, "managed_results", {}, "final-foreign-B", "final")).success).toBe(false);
      expect(scope(harness, chief.scopeId)).toEqual(corruptedFinal);
      noRootResult(harness, data);
      harness.db.update(agentTeamGraphScopes).set({ fanoutState: finalScope.fanoutState }).where(eq(agentTeamGraphScopes.id, chief.scopeId)).run();
      harness.db.update(agentTeamGraphDecisions).set({ admissionLease: finalLease }).where(eq(agentTeamGraphDecisions.id, finalDecision.id)).run();
      const finalPage = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results", {}, "final-sources", "final"),
        z.object({ finalSourceContext: z.object({ sourceResultIds: z.array(z.string()) }) }));
      expect(finalPage.finalSourceContext.sourceResultIds).toContain(a2Raw.id);
      expect(finalPage.finalSourceContext.sourceResultIds).not.toContain(a1Raw.id);
      await finish(harness, data, chief.threadId, "final", "One final from the original chief");
      await post(harness, data, chief.threadId, [{ type: "turn/completed", threadId: chief.threadId,
        providerThreadId: "native-" + chief.threadId, scope: turnScope("final"), status: "completed" }]);
      await recover(harness);
      await recover(harness);
      const results = harness.db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.taskId, data.accepted.task.id)).all();
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({ inputId: finals[0]!.targetInputId, output: "One final from the original chief" });
      expect(harness.db.select().from(agentTeamOriginDeliveries).all()).toHaveLength(1);
      expect(listEvents(harness.db, { threadId: data.thread.id }).filter((event) =>
        event.type === "system/operation" && JSON.parse(event.data).operation === AGENT_TEAM_RESULT_OPERATION)).toHaveLength(1);
      expect(harness.db.select().from(agentTeamTaskExecutions).where(eq(agentTeamTaskExecutions.taskId, data.accepted.task.id)).all()).toHaveLength(1);
      expect(requests(harness, chief.threadId)).toHaveLength(6);
    } finally { rpc.unregister(); }
  });
}, 60_000);
