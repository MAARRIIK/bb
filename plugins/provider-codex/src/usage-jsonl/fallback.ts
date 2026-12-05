import type { UsageMeasurement } from "../usage-contract.js";
import {
  readCodexLimitSnapshot,
  type CodexJsonlReadOptions,
} from "./reader.js";

export async function collectCodexJsonlFallback(
  options: CodexJsonlReadOptions,
): Promise<UsageMeasurement | null> {
  const { snapshot } = await readCodexLimitSnapshot(options);
  if (!snapshot) return null;
  return {
    accountKey: snapshot.accountKey,
    observedAt: snapshot.observedAt,
    usage: {
      status: "ok",
      accountEmail: null,
      plan: snapshot.planType
        ? { id: snapshot.planType, multiplier: null }
        : null,
      planLabel: snapshot.planType,
      windows: snapshot.windows.map((window) => ({
        id: `${snapshot.limitId}:${window.slot}`,
        kind:
          window.windowMinutes === 300
            ? "five-hour"
            : window.windowMinutes === 1440
              ? "daily"
              : window.windowMinutes === 10080
                ? "weekly"
                : "custom",
        label: `Last known · ${window.windowMinutes} minute window`,
        usedPercent: window.usedPercent,
        resetsAt: new Date(window.resetsAt).toISOString(),
        model: snapshot.limitId === "codex" ? null : snapshot.limitId,
        cost: null,
      })),
    },
  };
}
