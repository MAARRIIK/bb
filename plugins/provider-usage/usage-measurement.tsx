import { useUsageText } from "./usage-locale.js";
import { experimental_evaluateQuotaWindow } from "@get-bb/plugin-sdk";
import { useEffect, useState } from "react";
import type { UsageProvider } from "./usage-schema.js";
import type { UsageObservationWindow } from "./quota-observation-contract.js";
import {
  usageBarColorClass,
  formatUsageReset,
  formatUsageResetTimestamp,
} from "./usage-format.js";
import { cn } from "@/lib/utils";
import { formatUsageTimestamp } from "./usage-format.js";

function validDate(timestamp: number | null): Date | null {
  if (timestamp === null) return null;
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function UsageMeasurementDetails({
  account,
  unavailable,
}: {
  account: UsageProvider;
  unavailable: boolean;
}) {
  const t = useUsageText();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const observedDate = validDate(account.observedAt);
  const stale =
    account.observedAt !== null &&
    (unavailable ||
      account.refreshError !== undefined ||
      account.observedAt > now ||
      now - account.observedAt >= 5 * 60_000);
  return (
    <div className="space-y-0.5">
      <p title={account.source.pluginId}>
        {t("Source: ")}
        {account.source.displayName}
      </p>
      <p>
        {observedDate === null ? (
          t("Measurement time not reported.")
        ) : (
          <>
            {stale ? t("Last measurement (stale): ") : t("Last measurement: ")}
            <time dateTime={observedDate.toISOString()}>
              {formatUsageTimestamp(observedDate.getTime())}
            </time>
          </>
        )}
      </p>
    </div>
  );
}

function observationLabel(
  window: UsageObservationWindow,
  compact: boolean,
): string {
  const duration = window.durationSeconds;
  const label =
    duration === 18_000
      ? compact
        ? "5H"
        : "5 hour"
      : duration === 604_800
        ? compact
          ? "7D"
          : "7 day"
        : duration === 86_400
          ? compact
            ? "1D"
            : "1 day"
          : duration === null
            ? "Usage limit"
            : `${duration} seconds`;
  if (window.model === null) return label;
  const families: Record<string, string> = {
    fable: "Fable",
    sonnet: "Sonnet",
    opus: "Opus",
    haiku: "Haiku",
    other: "Other",
  };
  return `${families[window.model] ?? window.model} ${label}`;
}
function observationAmount(window: UsageObservationWindow): string {
  if (window.usedPercent === null) return "Unknown";
  const value = new Intl.NumberFormat(undefined, {
    maximumFractionDigits:
      window.utilizationPrecision === "approximate" ? 2 : 20,
  }).format(window.usedPercent);
  return `${window.utilizationPrecision === "approximate" ? "≈ " : ""}${value}% used`;
}
function ObservationWindow({
  window,
  compact,
  available,
}: {
  window: UsageObservationWindow;
  compact: boolean;
  available: boolean;
}) {
  const t = useUsageText();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = globalThis.setInterval(() => setNow(Date.now()), 60_000);
    return () => globalThis.clearInterval(timer);
  }, []);
  const evaluation = experimental_evaluateQuotaWindow(window, now, available);
  const [expanded, setExpanded] = useState(!compact);
  const label = t(observationLabel(window, compact));
  const fullLabel = t(observationLabel(window, false));
  const amount = t(observationAmount(window));
  const used = window.usedPercent;
  const reset = formatUsageReset(window.resetsAt);
  const resetAt = formatUsageResetTimestamp(window.resetsAt);
  const amountDate = validDate(window.utilizationObservedAt);
  return (
    <div className={cn("space-y-1", compact && "col-span-full")}>
      {compact ? (
        <button
          type="button"
          aria-label={`${fullLabel}: ${amount}`}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex w-full items-center justify-between gap-2 text-left text-2xs"
        >
          <span>{label}</span>
          <span>{amount}</span>
        </button>
      ) : (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span>{label}</span>
          <span>{amount}</span>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {t(
          evaluation.remainingPercent === null
            ? "Remaining unknown"
            : `${window.utilizationPrecision === "approximate" ? "≈ " : ""}${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(evaluation.remainingPercent)}% remaining`,
        )}{" "}
        · {t(evaluation.freshness)}
      </p>
      {used === null ? null : (
        <div
          role="progressbar"
          aria-label={`${fullLabel} usage`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(100, Math.max(0, used))}
          aria-valuetext={amount}
          className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          <div
            className={cn("h-full rounded-full", usageBarColorClass(used))}
            style={{ width: `${Math.min(100, Math.max(0, used))}%` }}
          />
        </div>
      )}
      {expanded ? (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <p>
            {reset ?? t("Reset time not reported.")}
            {resetAt === null ? "" : ` · ${resetAt}`}
          </p>
          <p>
            {window.model === null
              ? t("Account usage limit")
              : t(`Model family: ${window.model}`)}
          </p>
          {window.utilizationObservedAt === null ||
          window.utilizationSource === null ? null : (
            <p>
              {t("Amount source: ")}
              {window.utilizationSource} ·{" "}
              {amountDate === null ? (
                t("Measurement time unavailable.")
              ) : (
                <time dateTime={amountDate.toISOString()}>
                  {formatUsageTimestamp(amountDate.getTime())}
                </time>
              )}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
export function UsageObservationWindows({
  account,
  compact = false,
  unavailable = false,
}: {
  account: UsageProvider;
  compact?: boolean;
  unavailable?: boolean;
}) {
  const t = useUsageText();
  const observation = account.quotaObservation;
  if (!observation) return null;
  return (
    <div className={cn("space-y-3", compact && "col-span-full")}>
      {observation.refreshError ? (
        <p className="text-xs text-muted-foreground">
          {observation.refreshError} {t("Showing last update.")}
        </p>
      ) : null}
      {observation.windows.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("No usage limits observed yet.")}
        </p>
      ) : (
        observation.windows.map((window) => (
          <ObservationWindow
            key={window.id}
            window={window}
            compact={compact}
            available={
              !unavailable &&
              account.refreshError === undefined &&
              observation.refreshError === null
            }
          />
        ))
      )}
    </div>
  );
}
export function observationTone(
  account: UsageProvider,
): "warning" | "critical" | null {
  const observation = account.quotaObservation;
  if (!observation) return null;
  const max = Math.max(
    0,
    ...observation.windows.flatMap((window) =>
      window.usedPercent === null ? [] : [window.usedPercent],
    ),
  );
  return max >= 95 ? "critical" : max >= 80 ? "warning" : null;
}
