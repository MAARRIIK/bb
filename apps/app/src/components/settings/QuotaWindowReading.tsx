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
  const seconds = period === "five-hour" ? 18000 : 604800;
  const matches =
    snapshot?.windows.filter(
      (item) =>
        item.kind === period ||
        ((item.kind === "unknown" || item.kind === "custom") &&
          item.durationSeconds === seconds),
    ) ?? [];
  const shared = matches.filter((item) => item.model === null);
  if (shared.length === 1 && snapshot?.status === "observed")
    return (
      <QuotaWindowReading
        window={shared[0]}
        now={now}
        available={available}
        ru={ru}
      />
    );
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
          : shared.length > 1
            ? ru
              ? "Несколько лимитов"
              : "Multiple limits"
            : matches.length
              ? ru
                ? "По моделям"
                : "Per model"
              : ru
                ? "Период не указан"
                : "Period not reported";
  return <span className="workspace-usage-unknown">{reason}</span>;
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
  return matches.length === 1 ? matches[0] : undefined;
}
