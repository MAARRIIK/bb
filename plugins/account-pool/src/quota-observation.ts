import type { AccountSummary, FamilyQuota, LimitWindow } from "./contracts.js";
import {
  usageObservationSchema,
  type UsageObservation,
  type UsageObservationWindow,
} from "./quota-observation-contract.js";

function timestamp(value: number | null): number | null {
  return value !== null && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

function resetIso(value: number | null): string | null {
  if (value === null || !Number.isSafeInteger(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function projectWindow(
  id: string,
  model: string | null,
  window: FamilyQuota,
  exact?: LimitWindow,
): UsageObservationWindow {
  const raw = exact?.rawUsedPercent;
  const amountObservedAt = timestamp(exact?.rawUsedPercentObservedAt ?? null);
  const amountSource = exact?.rawUsedPercentSource ?? null;
  const exactAmount =
    raw !== undefined &&
    raw !== null &&
    amountObservedAt !== null &&
    amountSource !== null;
  const usedPercent =
    raw === undefined
      ? window.utilization === null || window.utilization < 0
        ? null
        : window.utilization * 100
      : exactAmount
        ? raw
        : null;
  const durationSeconds =
    exact?.durationSeconds ?? (model === null ? null : 604800);
  return {
    id,
    model,
    kind:
      durationSeconds === null
        ? "unknown"
        : durationSeconds === 18000
          ? "five-hour"
          : durationSeconds === 86400
            ? "daily"
            : durationSeconds === 604800
              ? "weekly"
              : "custom",
    durationSeconds,
    legacyDisplayMinutes: exact?.windowMinutes ?? null,
    state: usedPercent === null ? "unknown" : "known",
    usedPercent,
    utilizationPrecision:
      usedPercent === null
        ? "unknown"
        : raw === undefined
          ? "approximate"
          : "exact-provider",
    resetsAt: resetIso(window.resetAt),
    observedAt: timestamp(window.observedAt),
    measurementSource: window.source,
    utilizationObservedAt: exactAmount ? amountObservedAt : null,
    utilizationSource: exactAmount ? amountSource : null,
    reportedStatus: window.status,
  };
}

export function projectQuotaObservation(
  account: AccountSummary,
): UsageObservation {
  const unsupported = account.kind === "api-key";
  const windows: UsageObservationWindow[] = unsupported
    ? []
    : account.limitWindows.map((window) =>
        projectWindow(window.slot, null, window, window),
      );
  if (!unsupported) {
    for (const [family, window] of Object.entries(account.familyWeekly)) {
      if (window !== null)
        windows.push(projectWindow(`weekly:${family}`, family, window));
    }
  }
  return usageObservationSchema.parse({
    resource: {
      id: account.id,
      providerId: account.provider === "codex" ? "codex" : "claude-code",
      accountKey:
        account.provider === "codex"
          ? account.codexAccountId
            ? `openai:chatgpt:${account.codexAccountId}`
            : null
          : account.accountUuid === null
            ? null
            : `anthropic:account:${account.accountUuid}`,
      label: account.label,
      scope: { kind: "shared" },
    },
    observedAt: timestamp(account.observedAt),
    availability: unsupported
      ? "unsupported"
      : timestamp(account.observedAt) !== null || windows.length > 0
        ? "observed"
        : "never-observed",
    refreshError:
      account.error === null
        ? null
        : "Usage could not be collected for this account. Try refreshing usage.",
    windows,
  });
}
