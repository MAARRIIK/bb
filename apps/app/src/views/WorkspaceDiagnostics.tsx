import { useQueries } from "@tanstack/react-query";
import { useHosts } from "@/hooks/queries/host-queries";
import { providerAccountRegistryOptions } from "@/hooks/queries/provider-account-queries";
import { workspaceProviderProfiles } from "@/components/pickers/workspace-provider-profiles";
import {
  modelMenuProviderId,
  isolatedProfile,
} from "@/lib/subscription-profiles";
import { downloadJson } from "@/lib/download-json";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { PersistentResponsiveDrawerShell } from "@bb/shared-ui/responsive-overlay";
import { Button } from "@bb/shared-ui/button";
import { useSystemProviders } from "@/hooks/queries/system-queries";
import { IdeDiagnostics } from "@/components/settings/IdeToolsSettings";
import { workspaceProviderLabel } from "./workspace-provider-label";

export function WorkspaceDiagnostics({ ru }: { ru: boolean }) {
  const providers = useSystemProviders();
  const hosts = useHosts();
  const connected = hosts.isSuccess
    ? hosts.data.filter((h) => h.status === "connected")
    : [];
  const hostId = connected.length === 1 ? connected[0]?.id : undefined;
  const catalog = providers.data ?? [];
  const { tabs } = workspaceProviderProfiles(
    catalog.map((row) => ({
      value: row.id,
      label: row.displayName,
      disabled: !row.available,
    })),
    "",
    ru,
  );
  const scopes = hostId
    ? tabs
        .filter((tab) => !isolatedProfile(tab.value))
        .map((tab) => ({ expectedHostId: hostId, providerId: tab.value }))
    : [];
  const registry = useQueries({
    queries: scopes.map((scope) =>
      providerAccountRegistryOptions(scope, "directory"),
    ),
  });
  const checking =
    providers.isFetching ||
    hosts.isFetching ||
    registry.some((q) => q.isFetching);
  const rows = tabs.map((tab) => {
    const family = modelMenuProviderId(tab.value);
    const members = catalog.filter(
      (item) => modelMenuProviderId(item.id) === family,
    );
    const isolated = members.filter((item) => isolatedProfile(item.id)).length;
    const query =
      registry[scopes.findIndex((scope) => scope.providerId === tab.value)];
    const entries = query?.isSuccess
      ? query.data.entries.filter(
          (entry) => entry.removedAt === null && entry.revokedAt === null,
        )
      : undefined;
    const count = entries?.length ?? null;
    const needs =
      entries?.filter((entry) => entry.requiresSignIn).length ?? null;
    const available = members.some((row) => row.available);
    const info = [
      !available
        ? ru
          ? "Провайдер недоступен"
          : "Provider unavailable"
        : null,
      isolated
        ? ru
          ? "Изолированных профилей " + isolated
          : isolated + " isolated profiles"
        : null,
      count !== null
        ? ru
          ? "Профилей в реестре " + count
          : count + " registered profiles"
        : query?.isPending
          ? ru
            ? "Проверяем профили…"
            : "Checking profiles…"
          : !isolated
            ? ru
              ? "Реестр недоступен"
              : "Registry unavailable"
            : null,
      needs ? (ru ? "Требуют входа " + needs : needs + " need sign-in") : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      id: tab.value,
      family,
      label: workspaceProviderLabel(tab.label),
      available,
      isolated,
      count,
      needs,
      info,
    };
  });
  const exportSummary = () =>
    downloadJson("ide-provider-diagnostics-v1.json", {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      connectedHosts: hosts.isSuccess ? connected.length : null,
      providers: rows.map(({ family, available, count, isolated, needs }) => ({
        provider: [
          "codex",
          "claude-code",
          "acp-antigravity-acp",
          "acp-kimi-code",
          "acp-qwen-code",
        ].includes(family)
          ? family
          : "other",
        available,
        registeredProfiles: count,
        isolatedProfiles: isolated,
        requiresSignIn: needs,
      })),
    });
  const navigate = useNavigate();
  const [exporting, setExporting] = useState(false);
  return (
    <section className="workspace-diagnostics">
      <header className="workspace-page-heading">
        <div>
          <h1 className="text-2xl">{ru ? "Диагностика" : "Diagnostics"}</h1>
          <p>
            {ru
              ? "Подключения, профили и готовность команд."
              : "Connections, profiles and team readiness."}
          </p>
        </div>
        <div className="workspace-heading-actions">
          <button
            type="button"
            className="workspace-outline"
            disabled={checking || !providers.isSuccess}
            onClick={exportSummary}
          >
            {ru ? "Экспортировать" : "Export"}
          </button>
          <button
            type="button"
            className="workspace-primary"
            disabled={checking}
            onClick={() => {
              void providers.refetch();
              void hosts.refetch();
              for (const q of registry) void q.refetch();
            }}
          >
            {ru ? "Проверить всё" : "Check all"}
          </button>
        </div>
      </header>
      <div className="workspace-status-list">
        {providers.isPending ? (
          <p role="status">
            {ru ? "Загрузка подключений…" : "Loading connections…"}
          </p>
        ) : providers.isError ? (
          <p role="alert">
            {ru
              ? "Каталог подключений недоступен. Повторите проверку."
              : "Connection catalog unavailable. Retry the check."}
          </p>
        ) : providers.data?.length === 0 ? (
          <p>
            {ru ? "Нет подключённых провайдеров." : "No connected providers."}
          </p>
        ) : (
          rows.map((provider) => (
            <article key={provider.id} className="workspace-status-card">
              <i
                aria-hidden="true"
                data-available={
                  !provider.available || provider.needs
                    ? "attention"
                    : provider.count === null
                      ? "unknown"
                      : "available"
                }
              />
              <div>
                <h2 className="text-base">{provider.label}</h2>
                <p>{provider.info}</p>
              </div>
              <button
                type="button"
                className="workspace-outline"
                onClick={() =>
                  navigate(
                    "/workspace/models?provider=" +
                      encodeURIComponent(provider.id),
                  )
                }
              >
                {ru ? "Открыть" : "Open"}
              </button>
            </article>
          ))
        )}
        <p className="workspace-panel-note">
          {ru
            ? "Данные реестра доступны при одной подключённой машине. Вход и запуск моделей не проверяются."
            : "The registry requires one connected machine. Sign-in and model inference are not tested."}
        </p>
        <button
          type="button"
          className="workspace-outline"
          onClick={() => setExporting(true)}
        >
          {ru ? "Диагностика диалога" : "Thread diagnostics"}
        </button>
      </div>
      <PersistentResponsiveDrawerShell
        desktopCentered
        open={exporting}
        onOpenChange={setExporting}
        srLabel={ru ? "Экспорт диагностики" : "Diagnostic export"}
        contentClassName="mx-auto max-w-3xl"
      >
        <div className="min-h-0 overflow-y-auto space-y-6 p-6">
          <IdeDiagnostics />
          <Button variant="outline" onClick={() => setExporting(false)}>
            {ru ? "Закрыть" : "Close"}
          </Button>
        </div>
      </PersistentResponsiveDrawerShell>
    </section>
  );
}
