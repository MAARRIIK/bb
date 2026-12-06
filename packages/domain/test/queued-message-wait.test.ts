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

describe("team preparation queue wait", () => {
  it("preserves the captured intent ID", () => {
    expect(
      queuedMessageWaitingOnSchema.parse({
        kind: "team-preparing",
        intentId: "intent-1",
      }),
    ).toEqual({ kind: "team-preparing", intentId: "intent-1" });
  });
  it.each([undefined, null, "", 1])(
    "rejects an invalid intent ID %s",
    (intentId) => {
      expect(
        queuedMessageWaitingOnSchema.safeParse({
          kind: "team-preparing",
          intentId,
        }).success,
      ).toBe(false);
    },
  );
});

describe("team busy queue wait", () => {
  it("preserves the active launch ID", () => {
    expect(
      queuedMessageWaitingOnSchema.parse({
        kind: "team-busy",
        launchId: "launch-1",
      }),
    ).toEqual({ kind: "team-busy", launchId: "launch-1" });
  });

  it.each([undefined, null, "", 1])(
    "rejects an invalid launch ID %s",
    (launchId) => {
      expect(
        queuedMessageWaitingOnSchema.safeParse({ kind: "team-busy", launchId })
          .success,
      ).toBe(false);
    },
  );
});
