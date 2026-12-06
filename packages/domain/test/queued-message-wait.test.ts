import { describe, expect, it } from "vitest";
import { queuedMessageWaitingOnSchema } from "../src/queued-message.js";

describe("team capacity queue wait", () => {
  it.each(["team", "parent"])("preserves the %s capacity scope", (scope) => {
    expect(
      queuedMessageWaitingOnSchema.parse({ kind: "team-capacity", scope }),
    ).toEqual({ kind: "team-capacity", scope });
  });

  it.each([undefined, null, "worker", "", 1])(
    "rejects an invalid or absent scope %s",
    (scope) => {
      expect(
        queuedMessageWaitingOnSchema.safeParse({ kind: "team-capacity", scope })
          .success,
      ).toBe(false);
    },
  );
});
