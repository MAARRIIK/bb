import { useState } from "react";
import {
  evaluateQuotaWindow,
  type QuotaWindow,
  type QuotaSnapshot,
} from "@bb/domain";

export function QuotaPeriodReading({
  snapshot,
  period,
  now,
  available,
  ru,
}: {
  snapshot: QuotaSnapshot | undefined;
  period: "five-hour" | "weekly";
  now: number;
  available: boolean;
  ru: boolean;
}) {
  if (snapshot && snapshot.refreshError !== null) {
    return (
      <span className="workspace-usage-unknown">
        {ru ? "Ошибка обновления" : "Refresh failed"}
      </span>
    );
  }
  const seconds = period === "five-hour" ? 18000 : 604800;
  const matches =
    snapshot?.windows.filter(
      (item) =>
        item.kind === period ||
        ((item.kind === "unknown" || item.kind === "custom") &&
          item.durationSeconds === seconds),
    ) ?? [];
  const shared = matches.filter((item) => item.model === null);
  if (matches.length && snapshot?.status === "observed") {
    const breakdown =
      shared.length > 1
        ? matches
        : matches.filter((item) => item.model !== null);
    return (
      <>
        {shared.length === 1 && (
          <QuotaWindowReading
            window={shared[0]}
            now={now}
            available={available}
            ru={ru}
          />
        )}
        {breakdown.length > 0 && (
          <QuotaBreakdown
            key={JSON.stringify([snapshot.target, period])}
            windows={breakdown}
            now={now}
            available={available}
            ru={ru}
            multiple={shared.length > 1}
          />
        )}
      </>
    );
  }
  const reason =
    snapshot?.status === "unsupported"
      ? ru
        ? "Не поддерживается"
        : "Unsupported"
      : snapshot?.status === "error"
        ? ru
          ? "Ошибка источника"
          : "Source error"
        : !snapshot || snapshot.status !== "observed"
          ? ru
            ? "Нет данных"
            : "No data"
          : ru
            ? "Период не указан"
            : "Period not reported";
  return <span className="workspace-usage-unknown">{reason}</span>;
}

function QuotaBreakdown({
  windows,
  multiple,
  now,
  available,
  ru,
}: {
  windows: QuotaWindow[];
  multiple: boolean;
  now: number;
  available: boolean;
  ru: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer">
        {multiple
          ? ru
            ? "Несколько лимитов"
            : "Multiple limits"
          : ru
            ? "По моделям"
            : "Per model"}
      </summary>
      {expanded &&
        windows.map((item) => (
          <div
            key={JSON.stringify([item.id, item.model])}
            className="mt-2 break-words"
          >
            <small>{item.model ?? item.id}</small>
            <QuotaWindowReading
              window={item}
              now={now}
              available={available}
              ru={ru}
            />
          </div>
        ))}
    </details>
  );
}

export function QuotaWindowReading({
  window,
  now,
  available,
  ru,
}: {
  window: QuotaWindow | undefined;
  now: number;
  available: boolean;
  ru: boolean;
}) {
  if (!window)
    return (
      <span className="workspace-usage-unknown">
        {ru ? "Неизвестно" : "Unknown"}
      </span>
    );
  const reading = evaluateQuotaWindow(window, now, available);
  const known =
    reading.freshness === "fresh" && reading.remainingPercent !== null;
  return (
    <div className="workspace-usage-window">
      <span>
        {known
          ? (reading.authoritative ? "" : "≈ ") + reading.remainingPercent + "%"
          : ru
            ? "Неизвестно"
            : "Unknown"}
      </span>
      <small>
        {known
          ? window.resetsAt
            ? (ru ? "Сброс " : "Resets ") +
              new Date(window.resetsAt).toLocaleString(ru ? "ru-RU" : "en-US", {
                day: "2-digit",
                month: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
              })
            : ru
              ? "Срок сброса неизвестен"
              : "Reset time unknown"
          : reading.freshness === "unsupported"
            ? ru
              ? "Не поддерживается"
              : "Unsupported"
            : reading.freshness === "reset-due"
              ? ru
                ? "Период завершён"
                : "Period ended"
              : reading.freshness === "stale"
                ? ru
                  ? "Данные устарели"
                  : "Stale data"
                : reading.freshness === "clock-skew"
                  ? ru
                    ? "Расхождение часов"
                    : "Clock skew"
                  : ru
                    ? "Нет подтверждённых данных"
                    : "No verified data"}
      </small>
    </div>
  );
}

export function selectCurrentCliQuota(
  snapshots: readonly QuotaSnapshot[],
  hostId: string,
  providerId: string,
): QuotaSnapshot | undefined {
  const matches = snapshots.filter(
    (snapshot) =>
      snapshot.target.machineId === hostId &&
      snapshot.target.providerId === providerId,
  );
  if (providerId !== "codex" && providerId !== "claude-code")
    return matches.length === 1 ? matches[0] : undefined;
  const native = matches.filter(
    ({ target }) =>
      target.pluginId === "provider-" + providerId &&
      (target.resourceId === JSON.stringify([hostId, providerId]) ||
        target.resourceId === "native-cli"),
  );
  return native.length === 1 ? native[0] : undefined;
}
