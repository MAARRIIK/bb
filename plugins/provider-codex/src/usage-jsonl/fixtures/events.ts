export const NOW = Date.parse("2026-12-05T12:00:00Z");
export const OBSERVED = NOW - 60_000;
export const ACCOUNT = "openai:chatgpt:account-a";

export function event(
  options: {
    observedAt?: number;
    accountId?: string | null;
    used?: number;
    limitId?: string;
    resetsAt?: number;
  } = {},
) {
  const {
    observedAt = OBSERVED,
    accountId = "account-a",
    used = 42,
    limitId = "codex",
    resetsAt = NOW / 1000 + 300,
  } = options;
  return {
    timestamp: new Date(observedAt).toISOString(),
    type: "event_msg",
    payload: {
      type: "token_count",
      rate_limits: {
        ...(accountId === null ? {} : { account_id: accountId }),
        limit_id: limitId,
        plan_type: "pro",
        primary: {
          used_percent: used,
          window_minutes: 300,
          resets_at: resetsAt,
        },
        secondary: {
          used_percent: 67,
          window_minutes: 10080,
          resets_at: NOW / 1000 + 604_000,
        },
      },
    },
  };
}

export function jsonl(...events: unknown[]): string {
  return events.map((value) => JSON.stringify(value)).join("\n") + "\n";
}
