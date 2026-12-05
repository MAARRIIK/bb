import { z } from "zod";

const timestampSchema = z.iso.datetime({ offset: true });
const accountIdSchema = z.string().trim().min(1).max(256);
const windowSchema = z.object({
  used_percent: z.number().min(0).max(100),
  window_minutes: z.number().int().positive().max(525_600),
  resets_at: z.number().min(946_684_800).max(4_102_444_800),
});
const eventSchema = z.object({
  timestamp: timestampSchema,
  type: z.literal("event_msg"),
  payload: z.object({
    type: z.literal("token_count"),
    rate_limits: z.object({
      limit_id: z.string().min(1).max(256).optional(),
      account_id: accountIdSchema.optional(),
      plan_type: z.string().trim().min(1).max(128).nullish(),
      primary: z.unknown().optional(),
      secondary: z.unknown().optional(),
    }),
  }),
});

export type CodexLimitWindow = {
  slot: "primary" | "secondary";
  windowMinutes: number;
  usedPercent: number;
  remainingPercent: number;
  resetsAt: number;
};
export type CodexLimitSnapshot = {
  source: string;
  offset: number;
  accountKey: string | null;
  observedAt: number;
  limitId: string;
  planType: string | null;
  windows: CodexLimitWindow[];
};

export function parseCodexLimitLine(
  line: string,
  context: {
    source: string;
    offset: number;
    sourceAccountKey: string | null;
    now: number;
  },
): CodexLimitSnapshot | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  const parsed = eventSchema.safeParse(raw);
  if (!parsed.success) return null;
  const observedAt = Date.parse(parsed.data.timestamp);
  if (
    !Number.isSafeInteger(observedAt) ||
    observedAt < 946_684_800_000 ||
    observedAt > context.now
  )
    return null;
  const limits = parsed.data.payload.rate_limits;
  const eventAccountKey = limits.account_id
    ? `openai:chatgpt:${limits.account_id}`
    : null;
  if (
    eventAccountKey &&
    context.sourceAccountKey &&
    eventAccountKey !== context.sourceAccountKey
  )
    return null;
  const windows: CodexLimitWindow[] = [];
  for (const slot of ["primary", "secondary"] as const) {
    const window = windowSchema.safeParse(limits[slot]);
    if (!window.success) continue;
    const resetsAt = window.data.resets_at * 1000;
    if (!Number.isSafeInteger(resetsAt) || resetsAt <= observedAt) continue;
    windows.push({
      slot,
      windowMinutes: window.data.window_minutes,
      usedPercent: window.data.used_percent,
      remainingPercent: 100 - window.data.used_percent,
      resetsAt,
    });
  }
  if (windows.length === 0) return null;
  return {
    source: context.source,
    offset: context.offset,
    accountKey: eventAccountKey ?? context.sourceAccountKey,
    observedAt,
    limitId: limits.limit_id ?? "codex",
    planType: limits.plan_type ?? null,
    windows,
  };
}

export function selectCodexLimitSnapshot(
  snapshots: readonly CodexLimitSnapshot[],
  options: {
    accountKey: string | null;
    limitId: string;
    now: number;
    maxAgeMs: number;
  },
): CodexLimitSnapshot | null {
  const suitable = snapshots.filter(
    (snapshot) =>
      snapshot.accountKey === options.accountKey &&
      snapshot.limitId === options.limitId &&
      snapshot.observedAt <= options.now &&
      snapshot.observedAt >= options.now - options.maxAgeMs,
  );
  suitable.sort(
    (left, right) =>
      right.observedAt - left.observedAt ||
      (left.source < right.source ? -1 : left.source > right.source ? 1 : 0) ||
      right.offset - left.offset,
  );
  const latest = suitable[0];
  if (!latest) return null;
  const windows = latest.windows.filter(
    (window) => window.resetsAt > options.now,
  );
  return windows.length === 0 ? null : { ...latest, windows };
}
