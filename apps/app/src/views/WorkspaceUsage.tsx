import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  QuotaWindowReading as UsageWindow,
  QuotaPeriodReading,
} from "@/components/settings/QuotaWindowReading";
import { Button } from "@bb/shared-ui/button";
import {
  PersistentResponsiveDrawerShell,
  useResponsiveDrawerRealization,
} from "@bb/shared-ui/responsive-overlay";
import { WorkspaceProviderIcon as ProviderIcon } from "./WorkspaceProviderIcon";
import { PluginSettingsSections } from "@/components/plugin/PluginSettingsSections";
import { useSystemProviders } from "@/hooks/queries/system-queries";
import { sdk } from "@/lib/sdk";
import { downloadJson } from "@/lib/download-json";
import { workspaceProviderLabel } from "./workspace-provider-label";

export function WorkspaceUsage({ ru }: { ru: boolean }) {
  const inventory = useQuery({
    queryKey: ["workspace-quota-inventory"],
    queryFn: () => sdk.experimental_quota.inventory(),
    retry: false,
  });
  const providers = useSystemProviders();
  const [details, setDetails] = useState<string | null>(null);
  const { isContentRealized } = useResponsiveDrawerRealization({
    open: details === "settings",
  });
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);
  const snapshots = inventory.data?.snapshots ?? [];
  const selected = snapshots.find((item) => item.snapshotId === details);
  const selectedProvider = providers.data?.find(
    (item) => item.id === selected?.target.providerId,
  );
  const available =
    inventory.isSuccess && inventory.data.availability === "ready";
  const exportSnapshot = () =>
    downloadJson("ide-usage-v1.json", {
      schemaVersion: 1,
      availability: inventory.data?.availability ?? "unavailable",
      snapshots: snapshots.map((snapshot) => ({
        providerId: snapshot.target.providerId,
        machineId: snapshot.target.machineId,
        observedAt: snapshot.observedAt,
        status: snapshot.status,
        windows: snapshot.windows,
      })),
    });
  return (
    <section className="workspace-usage">
      <header className="workspace-page-heading">
        <div>
          <h1 className="text-2xl">
            {ru ? "Расход и лимиты" : "Usage and limits"}
          </h1>
          <p>
            {ru
              ? "Окна использования и сроки сброса. Для неизвестных и устаревших данных показан статус источника."
              : "Usage windows and reset times, with explicit unknown and stale states."}
          </p>
        </div>
        <div className="workspace-heading-actions">
          <button
            type="button"
            className="workspace-outline"
            disabled={inventory.isFetching}
            onClick={() => void inventory.refetch()}
          >
            {ru ? "Обновить" : "Refresh"}
          </button>
          <button
            type="button"
            className="workspace-outline"
            disabled={!available}
            onClick={exportSnapshot}
          >
            {ru ? "Экспортировать" : "Export"}
          </button>
        </div>
      </header>
      <div className="workspace-usage-metrics">
        <article>
          <span>{ru ? "Аккаунты" : "Accounts"}</span>
          <strong>
            {available
              ? new Set(
                  snapshots.flatMap((snapshot) =>
                    snapshot.target.accountKey === null
                      ? []
                      : [
                          snapshot.target.machineId +
                            ":" +
                            snapshot.target.providerId +
                            ":" +
                            snapshot.target.accountKey,
                        ],
                  ),
                ).size
              : "—"}
          </strong>
          <small>
            {ru
              ? "С подтверждённой привязкой источника"
              : "With attributed source identity"}
          </small>
        </article>
        <article>
          <span>{ru ? "Наблюдения" : "Observations"}</span>
          <strong>{available ? snapshots.length : "—"}</strong>
          <small>
            {ru ? "Сохранённые снимки квот" : "Saved quota snapshots"}
          </small>
        </article>
        <article>
          <span>{ru ? "Провайдеры" : "Providers"}</span>
          <strong>{providers.data?.length ?? "—"}</strong>
          <small>{ru ? "В каталоге IDE" : "In IDE catalog"}</small>
        </article>
      </div>
      <div className="workspace-usage-table-box">
        <table className="workspace-usage-table">
          <thead>
            <tr>
              {[
                ru ? "Поставщик / профиль" : "Provider / profile",
                ru ? "Состояние" : "State",
                ru ? "За 5 часов" : "5 hours",
                ru ? "За неделю" : "Week",
                ru ? "Доступных сбросов" : "Available resets",
                ru ? "Автосброс" : "Auto reset",
                "",
              ].map((label, index) => (
                <th key={index} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {snapshots.map((snapshot) => {
              const provider = providers.data?.find(
                (row) => row.id === snapshot.target.providerId,
              );
              return (
                <tr key={snapshot.snapshotId}>
                  <td>
                    <div className="workspace-usage-provider">
                      <ProviderIcon
                        providerKind="agent"
                        provider={
                          provider ?? {
                            id: snapshot.target.providerId,
                            icon: "Code",
                            logoUrl: null,
                          }
                        }
                        className="size-6"
                        aria-hidden="true"
                      />
                      <div>
                        <b>
                          {provider
                            ? workspaceProviderLabel(provider.displayName)
                            : snapshot.target.providerId}
                        </b>
                        <small
                          title={
                            snapshot.target.accountKey === null
                              ? ru
                                ? "Квота машины · профиль не установлен"
                                : "Machine quota · profile unattributed"
                              : snapshot.label
                          }
                        >
                          {snapshot.target.accountKey === null
                            ? ru
                              ? "Квота машины · профиль не установлен"
                              : "Machine quota · profile unattributed"
                            : snapshot.label}
                        </small>
                      </div>
                    </div>
                  </td>
                  <td>
                    {snapshot.status === "observed"
                      ? ru
                        ? "Есть наблюдение"
                        : "Observed"
                      : snapshot.status === "unsupported"
                        ? ru
                          ? "Не поддерживается"
                          : "Unsupported"
                        : ru
                          ? "Неизвестно"
                          : "Unknown"}
                  </td>
                  {(["five-hour", "weekly"] as const).map((period) => (
                    <td key={period}>
                      <QuotaPeriodReading
                        snapshot={snapshot}
                        period={period}
                        now={now}
                        available={available}
                        ru={ru}
                      />
                    </td>
                  ))}
                  <td>{ru ? "Неизвестно" : "Unknown"}</td>
                  <td>
                    <span
                      className="workspace-usage-policy-state"
                      role="img"
                      aria-label={
                        ru
                          ? "Автосброс: состояние неизвестно"
                          : "Auto reset: unknown"
                      }
                    >
                      <span
                        title={
                          ru
                            ? "Состояние доступно после выбора native-сеанса в окне лимитов."
                            : "Select a native session in Limits to inspect this state."
                        }
                      >
                        ?
                      </span>
                    </span>
                  </td>
                  <td>
                    <div className="workspace-usage-actions">
                      <span
                        title={
                          ru
                            ? "Для сброса выберите подтверждённый native-сеанс в окне лимитов."
                            : "Select a verified native session in Limits before resetting."
                        }
                      >
                        <button
                          type="button"
                          className="workspace-outline"
                          disabled
                        >
                          {ru ? "Сброс лимита" : "Reset limit"}
                        </button>
                      </span>
                      <button
                        type="button"
                        className="workspace-outline"
                        onClick={() => setDetails(snapshot.snapshotId)}
                      >
                        {ru ? "Открыть" : "Open"}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {inventory.isPending ? (
          <p role="status">{ru ? "Загрузка квот…" : "Loading quotas…"}</p>
        ) : inventory.isError || !available ? (
          <p role="alert">
            {ru
              ? "Источник квот недоступен. Данные не подставляются из другого аккаунта."
              : "Quota source unavailable. No account data is substituted."}
          </p>
        ) : snapshots.length === 0 ? (
          <p>
            {ru
              ? "Сохранённых наблюдений пока нет."
              : "No saved observations yet."}
          </p>
        ) : null}
      </div>
      <div className="workspace-usage-footer">
        <p className="workspace-panel-note">
          {ru
            ? "Квота машины не подменяет квоту профиля. Ручной сброс и автосброс требуют отдельного выбора native-сеанса и подтверждения."
            : "Machine usage does not stand in for profile usage. Manual and automatic resets require explicit native-session selection and confirmation."}
        </p>
        <button
          type="button"
          className="workspace-outline"
          onClick={() => setDetails("settings")}
        >
          {ru ? "Лимиты и сброс" : "Limits and reset"}
        </button>
      </div>
      <PersistentResponsiveDrawerShell
        desktopCentered
        open={details !== null}
        onOpenChange={(open) => {
          if (!open) setDetails(null);
        }}
        srLabel={
          details === "settings"
            ? ru
              ? "Источники квот и сброс"
              : "Quota sources and reset"
            : ru
              ? "Лимиты источника"
              : "Source limits"
        }
        contentClassName="mx-auto max-w-4xl"
      >
        <div className="space-y-6 p-6">
          {details === "settings" && isContentRealized ? (
            <PluginSettingsSections pluginId="bb--provider-usage" />
          ) : selected ? (
            <>
              <div>
                <h2 className="text-xl">
                  {selectedProvider
                    ? workspaceProviderLabel(selectedProvider.displayName)
                    : selected.target.providerId}
                </h2>
                <p>
                  {selected.target.accountKey === null
                    ? ru
                      ? "Квота машины"
                      : "Machine quota"
                    : selected.label}
                </p>
                <p className="workspace-model-note">
                  {selected.sourceLabel} ·{" "}
                  {selected.observedAt === null
                    ? ru
                      ? "Время неизвестно"
                      : "Time unknown"
                    : new Date(selected.observedAt).toLocaleString(
                        ru ? "ru-RU" : "en-US",
                      )}
                </p>
              </div>
              {selected.windows.map((window) => (
                <div
                  className="flex items-center justify-between gap-4"
                  key={window.id}
                >
                  <span>
                    {
                      {
                        "five-hour": ru ? "За 5 часов" : "5 hours",
                        weekly: ru ? "За неделю" : "Week",
                        daily: ru ? "За сутки" : "Day",
                        custom: ru ? "Другой период" : "Custom period",
                        unknown: ru ? "Период неизвестен" : "Unknown period",
                      }[window.kind]
                    }
                    {window.model ? " · " + window.model : ""}
                  </span>
                  <UsageWindow
                    window={window}
                    now={now}
                    available={available && selected.status === "observed"}
                    ru={ru}
                  />
                </div>
              ))}
              {!selected.windows.length ? (
                <p>
                  {ru ? "Источник не сообщил лимиты." : "No limits reported."}
                </p>
              ) : null}
            </>
          ) : details && details !== "settings" ? (
            <p role="status">
              {ru
                ? "Данные изменились. Откройте строку заново."
                : "Data changed. Reopen this row."}
            </p>
          ) : null}
          <Button variant="outline" onClick={() => setDetails(null)}>
            {ru ? "Закрыть" : "Close"}
          </Button>
        </div>
      </PersistentResponsiveDrawerShell>
    </section>
  );
}
