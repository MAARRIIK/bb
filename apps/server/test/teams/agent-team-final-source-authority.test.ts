import { eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import {
  agentTeamGraphDecisions,
  agentTeamGraphScopes,
  agentTeamTaskResults,
  getAgentTeamGraphScopeByRequest,
  providerAccountBindings,
  threads,
} from "@bb/db";
import {
  admit,
  begin,
  cleanupConnectedFixture,
  connectedToolResult,
  finish,
  type Fixture,
  reportPage,
  requests,
  tool,
  until,
} from "../helpers/agent-team-fanout-connected.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { internalAuthHeaders } from "../helpers/commands.js";
import { z } from "zod";

async function invokeAfterMutation(harness: TestAppHarness, data: Fixture, threadId: string, callId: string) {
  return harness.app.request("/internal/session/tool-call", {
    method: "POST",
    headers: internalAuthHeaders(harness),
    body: JSON.stringify({
      sessionId: data.session.id,
      threadId,
      providerThreadId: "native-" + threadId,
      turnId: "authority-final",
      callId,
      tool: "managed_results",
      arguments: {},
      source: { providerId: "codex", providerSessionId: null },
    }),
  });
}

afterEach(() => {
  cleanupConnectedFixture();
  vi.restoreAllMocks();
});

async function waitFor(harness: TestAppHarness, label: string, predicate: () => boolean) {
  try {
    await until(harness, predicate);
  } catch (error) {
    throw new Error(label + ": " + String(error), { cause: error });
  }
}

it("revalidates fresh admitted-final source authority and frozen cursor membership", async () => {
  await withTestHarness(async (harness) => {
    const { data, rpc, chief, members } = await begin(harness, 1, 1, 1);
    try {
      const acceptedIds: string[] = [];
      const outputs = ["Final source A\n" + "A checked evidence\n".repeat(80), "Final source B\n" + "B checked evidence\n".repeat(80)];
      await finish(harness, data, chief.threadId, "C-produce");
      const remainingMemberIds = new Set(members.map((member) => member.id));
      let index = 0;
      while (remainingMemberIds.size > 0) {
        await until(harness, () => members.some((member) =>
          remainingMemberIds.has(member.id) && requests(harness, member.targetThreadId).length === 1));
        const member = members.find((candidate) =>
          remainingMemberIds.has(candidate.id) && requests(harness, candidate.targetThreadId).length === 1);
        if (member === undefined) throw new Error("Missing actually admitted remaining member");
        remainingMemberIds.delete(member.id);
        const workTurn = "authority-member-" + index;
        const reviewTurn = "authority-review-" + index;
        await waitFor(harness, "member admitted", () => requests(harness, member.targetThreadId).length === 1);
        await admit(harness, data, rpc, member.targetThreadId, workTurn);
        await finish(harness, data, member.targetThreadId, workTurn, outputs[index]!);
        await waitFor(harness, "chief review admitted " + index, () => requests(harness, chief.threadId).length === index + 3);
        await admit(harness, data, rpc, chief.threadId, reviewTurn);
        const page = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results", {}, "authority-results-" + index, reviewTurn), reportPage);
        const result = page.results.find((item) => item.output === outputs[index]);
        if (result === undefined) throw new Error("Missing actual accepted member raw result");
        acceptedIds.push(result.id);
        connectedToolResult(await tool(harness, data, chief.threadId, "managed_verify", {
          resultId: result.id,
          verdict: "accepted",
          outcome: "success",
          evidence: { summary: "Checked exact branch report", references: [workTurn] },
        }, "authority-verify-" + index, reviewTurn), z.object({ verdict: z.literal("accepted") }));
        await finish(harness, data, chief.threadId, reviewTurn);
        index += 1;
      }
      await waitFor(harness, "final input admitted", () => requests(harness, chief.threadId).length === 5);
      await admit(harness, data, rpc, chief.threadId, "authority-final");
      const pageSchema = z.object({
        results: z.array(z.object({ id: z.string(), output: z.string() })),
        totalResults: z.number(),
        nextResultId: z.string().nullable(),
        finalSourceContext: z.object({
          finalDecisionId: z.string(),
          finalInputId: z.string(),
          canonicalSpecification: z.object({ prompt: z.string() }),
          sourceResultIds: z.array(z.string()),
        }),
      });
      const first = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results", { limit: 1 }, "authority-control", "authority-final"), pageSchema);
      expect(first.finalSourceContext.sourceResultIds).toEqual(expect.arrayContaining(acceptedIds));
      expect(first.finalSourceContext.canonicalSpecification.prompt).toContain("EXACT-D-SPEC:");
      const validCursor = first.nextResultId;
      if (validCursor === null) throw new Error("Expected frozen final source pagination");
      const continued = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results", { limit: 1, afterResultId: validCursor }, "authority-cursor-control", "authority-final"), pageSchema);
      expect(continued.finalSourceContext.sourceResultIds).toEqual(first.finalSourceContext.sourceResultIds);
      const unrelated = harness.db.select().from(agentTeamTaskResults).where(eq(agentTeamTaskResults.output, "Actual S raw")).get();
      if (unrelated === undefined) throw new Error("Missing actual excluded tester result");
      expect((await tool(harness, data, chief.threadId, "managed_results", { afterResultId: unrelated.id }, "authority-cursor-fault", "authority-final")).success).toBe(false);

      const scope = getAgentTeamGraphScopeByRequest(harness.db, { requestId: data.accepted.request.id, requestGeneration: data.accepted.request.generation });
      if (scope === null) throw new Error("Missing actual admitted graph scope");
      const decision = harness.db.select().from(agentTeamGraphDecisions).where(eq(agentTeamGraphDecisions.id, first.finalSourceContext.finalDecisionId)).get();
      const binding = harness.db.select().from(providerAccountBindings).where(eq(providerAccountBindings.id, data.binding.id)).get();
      if (decision === undefined || binding === undefined) throw new Error("Missing actual final decision or account binding");

      harness.db.update(providerAccountBindings).set({ revokedAt: Date.now() }).where(eq(providerAccountBindings.id, binding.id)).run();
      expect((await tool(harness, data, chief.threadId, "managed_results", {}, "authority-account-fault", "authority-final")).success).toBe(false);
      harness.db.update(providerAccountBindings).set({ revokedAt: null }).where(eq(providerAccountBindings.id, binding.id)).run();

      harness.db.update(threads).set({ providerSessionId: "authority-mutated-session" }).where(eq(threads.id, chief.threadId)).run();
      expect((await invokeAfterMutation(harness, data, chief.threadId, "authority-session-fault")).status).toBe(409);
      harness.db.update(threads).set({ providerSessionId: null }).where(eq(threads.id, chief.threadId)).run();

      harness.db.update(agentTeamGraphScopes).set({ currentControlInputId: null }).where(eq(agentTeamGraphScopes.id, scope.id)).run();
      expect((await tool(harness, data, chief.threadId, "managed_results", {}, "authority-leaf-fault", "authority-final")).success).toBe(false);
      harness.db.update(agentTeamGraphScopes).set({ currentControlInputId: first.finalSourceContext.finalInputId }).where(eq(agentTeamGraphScopes.id, scope.id)).run();

      harness.db.update(agentTeamGraphDecisions).set({ sourceHash: "0".repeat(64) }).where(eq(agentTeamGraphDecisions.id, decision.id)).run();
      expect((await tool(harness, data, chief.threadId, "managed_results", {}, "authority-source-fault", "authority-final")).success).toBe(false);
      harness.db.update(agentTeamGraphDecisions).set({ sourceHash: decision.sourceHash }).where(eq(agentTeamGraphDecisions.id, decision.id)).run();

      const restored = connectedToolResult(await tool(harness, data, chief.threadId, "managed_results", { limit: 10 }, "authority-restored-control", "authority-final"), pageSchema);
      expect(restored.finalSourceContext.sourceResultIds).toEqual(first.finalSourceContext.sourceResultIds);
      expect(restored.finalSourceContext.canonicalSpecification).toEqual(first.finalSourceContext.canonicalSpecification);
    } finally {
      rpc.unregister();
    }
  });
});
