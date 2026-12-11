import { expect, it } from "vitest";
import { agentTeamActivitySchema } from "../src/agent-team-activity.js";

const legacy = {
  version: 1,
  request: { id: "request", teamId: "team", projectId: "project", originThreadId: "origin", status: "running", generation: 0, definitionRevision: 1 },
  policy: { advisorActivation: "explicit-thread", memoryScope: "project", memoryProjectId: "project", globalMemory: "explicit-selection", advisorVerdict: "advice-only" },
  graph: null,
  items: [{
    task: { id: "task", parentTaskId: null, roleId: "lead", status: "queued", generation: 0 },
    configuredRole: null, execution: null, input: null, native: null, result: null, decision: null, branch: null,
    generationCurrent: true, diagnostic: "queued",
  }],
  nextCursor: null,
};
it("reads legacy activity without fabricating a task title or time", () => {
  const item = agentTeamActivitySchema.parse(legacy).items[0]!;
  expect(item.task.title).toBeNull();
  expect(item.activityAt).toBeNull();
});
it("accepts bounded Unicode titles and rejects invalid persisted timestamps", () => {
  const value = structuredClone(legacy);
  const item = agentTeamActivitySchema.parse(value).items[0]!;
  item.task.title = "😀".repeat(200);
  item.activityAt = Date.UTC(2026, 11, 9);
  expect(agentTeamActivitySchema.safeParse({ ...value, items: [item] }).success).toBe(true);
  for (const activityAt of [-1, 0.5, Number.POSITIVE_INFINITY, 8_640_000_000_000_001]) {
    expect(agentTeamActivitySchema.safeParse({ ...value, items: [{ ...item, activityAt }] }).success).toBe(false);
  }
  expect(agentTeamActivitySchema.safeParse({ ...value, items: [{ ...item, task: { ...item.task, title: "x".repeat(401) } }] }).success).toBe(false);
});
