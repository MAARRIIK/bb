import { strict as assert } from "node:assert";
import { test } from "node:test";
import { executionForDispatch, threadExecution } from "../factory/native-dispatch.ts";
import { factoryExecutionSchema, factoryCoordinatorSchema } from "../factory/contract.ts";

const execution = { providerId: "codex", model: "selected-model", permissionMode: "auto" as const, reasoningLevel: "high", serviceTier: "default" };
test("explicit model selection remains explicit across stage dispatch", () => {
  const result = executionForDispatch(factoryExecutionSchema.parse(execution), { ...execution, model: "other-model" });
  assert.equal(result.model, "selected-model");
  assert.ok("executionInputSources" in result);
  assert.deepEqual(result.executionInputSources, { providerId: "explicit", model: "explicit", permissionMode: "explicit", reasoningLevel: "explicit", serviceTier: "explicit" });
});
test("provider-specific unsupported settings fail closed at the factory boundary", () => {
  assert.throws(() => threadExecution("codex", { ...execution, reasoningLevel: "future-level" }));
  assert.throws(() => executionForDispatch(null, { ...execution, serviceTier: "future-tier" }));
  assert.deepEqual(threadExecution("codex", execution), execution);
});
test("pending coordinator observation survives the persisted schema", () => {
  const row = { status: "ready", intentId: "intent-a", startedAt: "2026-12-09T00:00:00Z", legacyRunCount: 0, threadId: "thr_test", nativeStatus: "pending", error: null };
  const parsed = factoryCoordinatorSchema.parse(row);
  assert.ok(parsed.status === "ready");
  assert.equal(parsed.nativeStatus, "pending");
});

