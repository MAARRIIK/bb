import { describe, expect, it } from "vitest";
import { describeQueueWait } from "../commands/thread/actions.js";

describe("team capacity queue explanation", () => {
  it.each([
    { scope: "team", expected: "waiting for team capacity" },
    { scope: "parent", expected: "waiting for parent task capacity" },
  ] as const)(
    "names the $scope limit without presenting a schedule",
    ({ scope, expected }) => {
      expect(
        describeQueueWait({
          sendAt: Date.now() + 60_000,
          waitingOn: { kind: "team-capacity", scope },
        }),
      ).toBe(expected);
    },
  );
});
