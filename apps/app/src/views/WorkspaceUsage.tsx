import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useWorkspaceQuota } from "@/hooks/queries/provider-account-queries";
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
import { isolatedProfile, subscriptions } from "@/lib/subscription-profiles";
import type { QuotaSnapshot } from "@bb/domain";
import { workspaceProviderLabel } from "./workspace-provider-label";

function measurementTime(value: number | null, ru: boolean) {
  const date = value === null ? null : new Date(value);
  if (!date || !Number.isFinite(date.getTime()))
    return ru ? "Время неизвестно" : "Time unknown";
  return (
    <time dateTime={date.toISOString()}>
      {date.toLocaleString(ru ? "ru-RU" : "en-US")}
    </time>
  );
}

function availableProfiles<T extends { id: string }>(
  providers: readonly T[],
  snapshots: QuotaSnapshot[],
) {
  return providers.flatMap((provider) => {
    const profile = isolatedProfile(provider.id);
    return profile &&
      !snapshots.some((snapshot) => snapshot.target.providerId === provider.id)
      ? [{ provider, profile }]
      : [];
  });
}

export function WorkspaceUsage({ ru }: { ru: boolean }) {
  const inventory = useWorkspaceQuota();
  const providers = useSystemProviders();
  const [details, setDetails] = useState<string | null>(null);
  const { isContentRealized } = useResponsiveDrawerRealization({
    open: details === "settings",
  });
  const [tick, setTick] = useState(Date.now);
  const now = Math.max(tick, inventory.dataUpdatedAt);
  useEffect(() => {
    const timer = window.setInterval(() => setTick(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);
  const snapshots = inventory.data?.snapshots ?? [];
  const sourceKey = ({ target: t }: QuotaSnapshot) =>
    JSON.stringify([
      t.machineId,
      t.pluginId,
      t.resourceId,
      t.providerId,
      t.accountKey,
    ]);
  const selected = snapshots.find((item) => sourceKey(item) === details);
  const reading = useMutation({
    retry: false,
    mutationFn: async (source: QuotaSnapshot) => {
      const result = await sdk.experimental_quota.read({
        target: source.target,
        refresh: source.target.accountKey !== null && source.refreshSupported,
      });
      if (
        sourceKey(result) !== sourceKey(source) ||
        result.refreshError ||
        result.status !== "observed"
      )
        throw Error("Observation unavailable");
    },
    onSettled: async () => {
      await inventory.refetch();
    },
  });
  const missingProfiles = availableProfiles(providers.data ?? [], snapshots);
  function accountLabel(snapshot: QuotaSnapshot) {
    const names = inventory.data?.profileLinks
      ?.filter((link) => link.snapshotId === snapshot.snapshotId)
      .map((link) => link.label)
      .filter(Boolean);
    if (names?.length) return names.join(" · ");
    const isolated = isolatedProfile(snapshot.target.providerId);
    if (isolated) return isolated.name;
    if (
      snapshot.target.pluginId === "provider-codex" &&
      snapshot.label === "Codex"
    )
      return ru ? "Текущий CLI" : "Current CLI";
    return snapshot.label;
  }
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
        refreshFailed: snapshot.refreshError !== null,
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
              ? "Показан остаток лимита. Данные обновляются каждые две минуты."
              : "Remaining quota updates every two minutes."}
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
                              : accountLabel(snapshot)
                          }
                        >
                          {snapshot.target.accountKey === null
                            ? ru
                              ? "Квота машины · профиль не установлен"
                              : "Machine quota · profile unattributed"
                            : accountLabel(snapshot)}
                        </small>
                      </div>
                    </div>
                  </td>
                  <td>
                    {snapshot.status === "observed"
                      ? ru
                        ? "Есть наблюдение"
                        : "Observed"
                      : snapshot.status === "error"
                        ? ru
                          ? "Ошибка источника"
                          : "Source error"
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
                        available={available && snapshot.refreshError === null}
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
                        onClick={() => setDetails(sourceKey(snapshot))}
                      >
                        {ru ? "Открыть" : "Open"}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {available &&
              missingProfiles.map(({ provider, profile }) => (
                <tr key={provider.id}>
                  <td>
                    <div className="workspace-usage-provider">
                      <ProviderIcon
                        providerKind="agent"
                        provider={provider}
                        className="size-6"
                        aria-hidden="true"
                      />
                      <div>
                        <b>{subscriptions[profile.family].label}</b>
                        <small>{profile.name}</small>
                      </div>
                    </div>
                  </td>
                  <td colSpan={6}>
                    {ru
                      ? "Нет замера для этого профиля"
                      : "No measurement for this profile"}
                  </td>
                </tr>
              ))}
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
        ) : snapshots.length === 0 && missingProfiles.length === 0 ? (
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
        contentClassName={
          details === "settings"
            ? "mx-auto max-w-4xl"
            : "mx-auto workspace-usage-detail"
        }
      >
        <div className="min-h-0 overflow-y-auto space-y-6 p-6">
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
                    : accountLabel(selected)}
                </p>
                <p className="workspace-model-note">
                  {selected.sourceLabel} ·{" "}
                  {measurementTime(selected.observedAt, ru)}
                </p>
                {selected.status !== "unsupported" && (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!available || reading.isPending}
                      onClick={() => reading.mutate(selected)}
                    >
                      {reading.isPending &&
                      reading.variables &&
                      sourceKey(reading.variables) === details
                        ? ru
                          ? "Проверяем…"
                          : "Checking…"
                        : selected.target.accountKey === null
                          ? ru
                            ? "Прочитать лимиты машины"
                            : "Read machine limits"
                          : selected.refreshSupported
                            ? ru
                              ? "Обновить лимиты аккаунта"
                              : "Refresh account limits"
                            : ru
                              ? "Прочитать данные источника"
                              : "Read source data"}
                    </Button>
                    {reading.isError &&
                      sourceKey(reading.variables) === details && (
                        <p role="alert">
                          {ru
                            ? "Новых данных нет. Проверьте подключение и выбранный аккаунт."
                            : "No new data. Check the connection and selected account."}
                        </p>
                      )}
                  </>
                )}
              </div>
              {selected.windows.map((window) => (
                <div
                  className="flex flex-wrap items-center justify-between gap-4"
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
                    <small className="workspace-model-note block">
                      {ru ? "Замер" : "Measured"} ·{" "}
                      {measurementTime(
                        window.utilizationPrecision === "exact-provider"
                          ? window.utilizationObservedAt
                          : window.observedAt,
                        ru,
                      )}
                    </small>
                  </span>
                  <UsageWindow
                    window={window}
                    now={now}
                    available={
                      available &&
                      selected.status === "observed" &&
                      selected.refreshError === null
                    }
                    ru={ru}
                  />
                </div>
              ))}
              {!selected.windows.length ? (
                <p>
                  {selected.status === "unsupported"
                    ? ru
                      ? "Источник не поддерживает показ лимитов."
                      : "This source does not support limits."
                    : ru
                      ? "Источник не сообщил лимиты."
                      : "No limits reported."}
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
