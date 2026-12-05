import { describe, expect, it } from "vitest";
import { parseCodexLimitLine, selectCodexLimitSnapshot } from "./parser.js";
import { ACCOUNT, event, NOW, OBSERVED } from "./fixtures/events.js";

function parse(
  raw: unknown,
  source = "/codex/sessions/a.jsonl",
  offset = 0,
  sourceAccountKey: string | null = null,
) {
  return parseCodexLimitLine(JSON.stringify(raw), {
    source,
    offset,
    sourceAccountKey,
    now: NOW,
  });
}
const selection = {
  accountKey: ACCOUNT,
  limitId: "codex",
  now: NOW,
  maxAgeMs: 8 * 86400_000,
};

describe("Codex local rate_limits boundary", () => {
  it("extracts recorded windows, remaining percent and original measurement time", () => {
    expect(parse(event())).toMatchObject({
      accountKey: ACCOUNT,
      observedAt: OBSERVED,
      planType: "pro",
      windows: [
        {
          windowMinutes: 300,
          usedPercent: 42,
          remainingPercent: 58,
          resetsAt: NOW + 300_000,
        },
        { windowMinutes: 10080, usedPercent: 67, remainingPercent: 33 },
      ],
    });
    const legacy = event({ accountId: null });
    Reflect.deleteProperty(legacy.payload.rate_limits, "limit_id");
    expect(parse(legacy)).toMatchObject({ accountKey: null, limitId: "codex" });
  });

  it.each([
    { timestamp: "not-a-date" },
    { timestamp: "2026-02-30T00:00:00Z" },
    { timestamp: "2026-12-05T12:00:00" },
    { timestamp: NOW },
    { timestamp: NOW / 1000 },
    { timestamp: new Date(NOW + 1).toISOString() },
    { type: "response_item" },
    { payload: { type: "token_count", rate_limits: null } },
    { payload: { type: "message", rate_limits: event().payload.rate_limits } },
  ])("rejects malformed or ambiguous event boundaries %j", (override) => {
    expect(parse({ ...event(), ...override })).toBeNull();
  });

  it.each([
    { used_percent: -1 },
    { used_percent: 101 },
    { used_percent: "42" },
    { used_percent: true },
    { used_percent: null },
    { used_percent: Infinity },
    { window_minutes: 0 },
    { window_minutes: 0.1 },
    { window_minutes: "300" },
    { resets_at: NOW + 300_000 },
    { resets_at: 1e100 },
    { resets_at: "2026-12-05T12:05:00Z" },
    { resets_at: null },
    { resets_at: OBSERVED / 1000 },
    { resets_at: 0 },
  ])("never invents usage for invalid windows %j", (override) => {
    const raw = event();
    const window = { ...raw.payload.rate_limits.primary, ...override };
    expect(
      parse({
        ...raw,
        payload: {
          ...raw.payload,
          rate_limits: { primary: window, secondary: null },
        },
      }),
    ).toBeNull();
  });

  it("allows explicit timezone offsets and epoch seconds with millisecond precision", () => {
    const raw = event({ resetsAt: NOW / 1000 + 300.125 });
    raw.timestamp = "2026-12-05T14:59:00+03:00";
    expect(parse(raw)).toMatchObject({
      observedAt: OBSERVED,
      windows: [{ resetsAt: NOW + 300_125 }, {}],
    });
  });

  it("retains a complete window without fabricating a missing sibling", () => {
    const raw = event();
    expect(
      parse({
        ...raw,
        payload: {
          ...raw.payload,
          rate_limits: { primary: raw.payload.rate_limits.primary },
        },
      })?.windows,
    ).toHaveLength(1);
    expect(
      parse({
        timestamp: raw.timestamp,
        type: "event_msg",
        payload: { type: "token_count" },
      }),
    ).toBeNull();
  });

  it("selects newest timestamp across out-of-order sources with stable tie breaking", () => {
    const old = parse(event({ observedAt: OBSERVED - 1000, used: 1 }))!;
    const a = parse(event({ used: 10 }), "/a", 0)!;
    const b = parse(event({ used: 20 }), "/b", 0)!;
    const laterLine = parse(event({ used: 30 }), "/a", 100)!;
    for (const snapshots of [
      [b, old, a, laterLine],
      [laterLine, a, old, b],
    ]) {
      expect(selectCodexLimitSnapshot(snapshots, selection)).toMatchObject({
        source: "/a",
        offset: 100,
        windows: [{ usedPercent: 30 }, {}],
      });
    }
  });

  it("never combines accounts or quota pools and requires explicit source association", () => {
    const unknown = parse(event({ accountId: null }))!;
    const foreign = parse(event({ accountId: "account-b" }))!;
    const spark = parse(event({ limitId: "codex_bengalfox" }))!;
    expect(
      selectCodexLimitSnapshot([foreign, unknown, spark], selection),
    ).toBeNull();
    expect(
      selectCodexLimitSnapshot([unknown], { ...selection, accountKey: null })
        ?.accountKey,
    ).toBeNull();
    expect(
      parse(event({ accountId: null }), "/a", 0, ACCOUNT)?.accountKey,
    ).toBe(ACCOUNT);
    expect(
      parse(event({ accountId: "account-b" }), "/a", 0, ACCOUNT),
    ).toBeNull();
    expect(
      selectCodexLimitSnapshot([foreign], { ...selection, accountKey: null }),
    ).toBeNull();
  });

  it("does not revive an older snapshot after the newest one expired", () => {
    const old = parse(event({ observedAt: OBSERVED - 1000 }))!;
    const latest = parse({
      ...event({ observedAt: NOW - 1000 }),
      payload: {
        type: "token_count",
        rate_limits: {
          account_id: "account-a",
          primary: {
            used_percent: 80,
            window_minutes: 300,
            resets_at: NOW / 1000,
          },
        },
      },
    })!;
    expect(selectCodexLimitSnapshot([old, latest], selection)).toBeNull();
    expect(
      selectCodexLimitSnapshot([old], { ...selection, maxAgeMs: 10 }),
    ).toBeNull();
    expect(selectCodexLimitSnapshot([], selection)).toBeNull();
  });
});
