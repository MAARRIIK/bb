import {
  hasUnlistedCodexCli,
  previousCodexCount,
  rememberCodexCount,
  profileCountLabel,
  profileCounts,
} from "@/lib/provider-profile-count";
import type { ProviderAccountRegistryResponse } from "@bb/server-contract";
import { useQuery } from "@tanstack/react-query";
import { workspaceConnectionOptions } from "@/hooks/queries/workspace-connection";
import {
  modelMenuProviderId,
  subscriptions,
} from "@/lib/subscription-profiles";
import { workspaceProviderProfiles } from "@/components/pickers/workspace-provider-profiles";
import { useState, useEffect, useRef } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  defaultAppSettings,
  webProviderCatalog,
  type WebProviderId,
} from "@bb/domain";
import type { ProviderInfo } from "@bb/domain";
import { workspaceProviderDirectory } from "./workspace-provider-directory";
import {
  useProviderAccountRegistry,
  type ProviderAccountScope,
} from "@/hooks/queries/provider-account-queries";
import { WebConnectionsSettings } from "@/components/settings/WebConnectionsSettings";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { PersistentResponsiveDrawerShell } from "@bb/shared-ui/responsive-overlay";
import { WorkspaceProviderIcon as ProviderIcon } from "./WorkspaceProviderIcon";
import { workspaceProviderLabel } from "./workspace-provider-label";
import {
  ProviderAccountsSettings,
  type ProviderAccountActions,
} from "@/components/settings/ProviderAccountsSettings";
import { ProvidersSettingsSection } from "@/components/settings/ProvidersSettingsSection";
import {
  useSystemConfig,
  useSystemProviders,
  useSystemProviderCatalog,
} from "@/hooks/queries/system-queries";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";

export function WorkspaceModels({ ru }: { ru: boolean }) {
  const [search, setSearch] = useSearchParams();
  const providers = useSystemProviders();
  const directory = workspaceProviderDirectory(providers.data ?? []);
  const catalog = useSystemProviderCatalog();
  const setupProviders = workspaceProviderDirectory(
    catalog.data ?? [],
  ).connections.filter(
    (entry) =>
      entry.enabled &&
      entry.pluginEnabled &&
      !providers.data?.some((provider) => provider.id === entry.id),
  );
  const config = useSystemConfig();
  const update = useUpdateGeneralSettings();
  const [lastProvider] = useState(() => {
    try {
      return sessionStorage.getItem("bb.workspace.models.provider");
    } catch {
      return null;
    }
  });
  const chosenProvider =
    search.get("provider") ??
    (providers.data?.some((row) => row.id === lastProvider) ||
    webProviderCatalog.some((row) => row.id === lastProvider)
      ? lastProvider
      : null);
  useEffect(() => {
    if (chosenProvider)
      try {
        sessionStorage.setItem("bb.workspace.models.provider", chosenProvider);
      } catch {}
  }, [chosenProvider]);
  const setChosenProvider = (providerId: string) =>
    setSearch(
      (current) => {
        const next = new URLSearchParams(current);
        next.set("provider", providerId);
        return next;
      },
      { replace: true },
    );
  const [settings, setSettings] = useState(false);
  const settingsScroll = useRef<HTMLDivElement>(null);
  const [webSettings, setWebSettings] = useState(false);
  const [webProvider, setWebProvider] = useState<WebProviderId>("deepseek-web");
  const requestedWebProvider =
    webProviderCatalog.find(
      (provider) => provider.id === search.get("webProvider"),
    )?.id ?? webProvider;
  const [connectRequested, setConnectRequested] = useState(false);
  const [connectMachineTarget, setConnectMachineTarget] =
    useState<HTMLDivElement | null>(null);
  const webOpen = webSettings || search.get("connect") === "web";
  const closeWeb = () => {
    setWebSettings(false);
    setSearch(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("connect");
        next.delete("webProvider");
        return next;
      },
      { replace: true },
    );
  };
  const [accountSettingsTarget, setAccountSettingsTarget] =
    useState<HTMLDivElement | null>(null);
  const [scope, setScope] = useState<ProviderAccountScope | null>(null);
  const accountActions = useRef<ProviderAccountActions>(null);
  const [checking, setChecking] = useState(false);
  const defaultProvider = config.data?.generalSettings.defaultProviderId;
  const selectedId =
    chosenProvider ??
    providers.data?.find((provider) => provider.id === defaultProvider)?.id ??
    providers.data?.[0]?.id;
  const selected = providers.data?.find(
    (provider) => provider.id === selectedId,
  );
  const [remembered, setRemembered] = useState(readLastProfiles);
  const explicitProfile =
    chosenProvider === selected?.id ? chosenProvider : null;
  const familyId = Object.values(subscriptions).find(
    ({ id }) => explicitProfile && id === modelMenuProviderId(explicitProfile),
  )?.id;
  if (
    familyId &&
    explicitProfile &&
    remembered.get(familyId) !== explicitProfile
  )
    setRemembered(new Map(remembered).set(familyId, explicitProfile));
  useEffect(() => {
    if (!explicitProfile || !familyId) return;
    try {
      sessionStorage.setItem(
        "bb.workspace.models.profile." + familyId,
        explicitProfile,
      );
    } catch {}
  }, [explicitProfile, familyId]);
  const { tabs, accounts } = workspaceProviderProfiles(
    directory.connections.map((provider) => ({
      value: provider.id,
      label: provider.displayName,
    })),
    selectedId ?? "",
    ru,
    selectedId ?? "",
    remembered,
  );
  const connections = tabs.flatMap((tab) => {
    const row = directory.connections.find(
      (provider) => provider.id === tab.value,
    );
    return row ? [{ ...row, displayName: tab.label }] : [];
  });
  const selectedLabel = selected
    ? workspaceProviderLabel(
        connections.find((p) => p.id === selected.id)?.displayName ??
          selected.displayName,
      )
    : "";
  const selectedPlugin = catalog.data?.find(
    (entry) => entry.id === selected?.id && entry.pluginEnabled,
  )?.pluginId;
  const selectedWeb = webProviderCatalog.find(
    (provider) => provider.id === selectedId,
  );
  const openWeb = (providerId: WebProviderId) => {
    setWebProvider(providerId);
    setWebSettings(true);
  };
  return (
    <section className="workspace-models">
      <header className="workspace-page-heading">
        <div>
          <h1 className="text-2xl">
            {ru ? "Модели и аккаунты" : "Models and accounts"}
          </h1>
          <p>
            {ru
              ? "Подключения, профили и модели для чата."
              : "Connections, profiles and chat models."}
          </p>
        </div>
        <div className="workspace-heading-actions">
          <button
            type="button"
            className="workspace-icon-button"
            aria-label={ru ? "Настройки провайдеров" : "Provider settings"}
            onClick={() => {
              if (settingsScroll.current) settingsScroll.current.scrollTop = 0;
              setSettings(true);
            }}
          >
            <Icon name="Settings" className="size-5" />
          </button>
        </div>
      </header>
      <div className="workspace-providers-layout">
        <nav
          className="workspace-provider-nav"
          aria-label={ru ? "Провайдеры" : "Providers"}
        >
          <div className="workspace-cap">
            {ru ? "Провайдеры" : "Providers"} ·{" "}
            {providers.data
              ? providers.data.length -
                directory.connections.length +
                connections.length
              : "—"}
          </div>
          <div className="workspace-provider-family">
            <div className="workspace-provider-family-label">
              {ru ? "Подключения" : "Connections"}
            </div>
            {connections.map((provider) => (
              <ProviderDirectoryItem
                key={provider.id}
                provider={provider}
                scope={scope}
                selected={selectedId === provider.id}
                ru={ru}
                onClick={() => setChosenProvider(provider.id)}
              />
            ))}
            {setupProviders.map((provider) => (
              <Link
                key={provider.id}
                className="workspace-provider-item"
                to={`/settings/plugins/${encodeURIComponent(provider.pluginId)}`}
              >
                <ProviderIcon
                  providerKind="agent"
                  provider={provider.info ?? provider}
                  className="size-6"
                  aria-hidden="true"
                />
                <span>
                  <b>{workspaceProviderLabel(provider.displayName)}</b>{" "}
                  <small>{ru ? "Требуется настройка" : "Setup required"}</small>
                </span>
              </Link>
            ))}
          </div>
          <div className="workspace-provider-family workspace-provider-family-web">
            <div className="workspace-provider-family-label">WEB</div>
            {directory.web.map(({ catalog: provider, provider: registered }) =>
              registered ? (
                <ProviderDirectoryItem
                  key={registered.id}
                  provider={registered}
                  scope={scope}
                  selected={selectedId === registered.id}
                  ru={ru}
                  onClick={() => {
                    setChosenProvider(registered.id);
                    openWeb(provider.id);
                  }}
                />
              ) : (
                <button
                  type="button"
                  key={provider.id}
                  className="workspace-provider-item"
                  onClick={() => {
                    setChosenProvider(provider.id);
                    openWeb(provider.id);
                  }}
                >
                  <ProviderIcon
                    providerKind="agent"
                    provider={
                      providers.data?.find(
                        (row) =>
                          row.id ===
                          (provider.id === "claude-web"
                            ? "claude-code"
                            : provider.id === "kimi-web"
                              ? "acp-kimi-code"
                              : provider.id === "qwen-web"
                                ? "acp-qwen-code"
                                : provider.id),
                      ) ?? { id: provider.id }
                    }
                    className="size-6"
                    aria-hidden="true"
                  />
                  <span>
                    <b>{provider.label}</b>
                    <small>{ru ? "Настройки" : "Settings"}</small>
                  </span>
                </button>
              ),
            )}
          </div>
        </nav>
        <div className="workspace-provider-content">
          {providers.isRefetchError && providers.data && (
            <div role="alert" className="workspace-model-note">
              {ru
                ? "Не удалось обновить список провайдеров. Показаны последние данные."
                : "Could not refresh providers. Showing the last available list."}
              <Button
                variant="outline"
                size="sm"
                onClick={() => void providers.refetch()}
              >
                {ru ? "Повторить" : "Retry"}
              </Button>
            </div>
          )}
          {providers.isPending ? (
            <p role="status">
              {ru ? "Загрузка провайдеров…" : "Loading providers…"}
            </p>
          ) : providers.isError && !providers.data ? (
            <div role="alert">
              <p>
                {ru
                  ? "Не удалось загрузить провайдеры."
                  : "Could not load providers."}
              </p>
              <Button onClick={() => void providers.refetch()}>
                {ru ? "Повторить" : "Retry"}
              </Button>
            </div>
          ) : selectedWeb ? (
            <>
              <header className="workspace-provider-header">
                <ProviderIcon
                  providerKind="agent"
                  provider={{ id: selectedWeb.id }}
                  className="size-6"
                  aria-hidden="true"
                />
                <div>
                  <h2 className="text-xl">{selectedWeb.label}</h2>
                  <span>
                    {ru
                      ? "Вход через сайт в отдельном окне"
                      : "Website sign-in in a separate window"}
                  </span>
                </div>
              </header>
              <section className="workspace-accounts-box">
                <header className="workspace-box-head">
                  <h2 className="text-base">{ru ? "Аккаунты" : "Accounts"}</h2>
                  <button
                    type="button"
                    className="workspace-outline"
                    onClick={() => openWeb(selectedWeb.id)}
                  >
                    {ru ? "Подключить аккаунт" : "Connect account"}
                  </button>
                </header>
                <p className="workspace-model-note">
                  {ru
                    ? "Каждый аккаунт входит в сайт отдельно. Пароль, MFA и CAPTCHA вводятся в окне сайта."
                    : "Each account signs in separately. Passwords, MFA and CAPTCHA are entered on the website."}
                </p>
              </section>
            </>
          ) : selected ? (
            <>
              <header className="workspace-provider-header">
                <span className="workspace-provider-glyph">
                  <ProviderIcon
                    providerKind="agent"
                    provider={selected}
                    className="size-6"
                    aria-hidden="true"
                  />
                </span>
                <div>
                  <h2 className="text-xl">
                    {workspaceProviderLabel(selected.displayName)}
                  </h2>
                  <span>
                    {selected.available
                      ? selected.id === "chatgpt"
                        ? ru
                          ? "Вход через ChatGPT"
                          : "Sign in with ChatGPT"
                        : selected.id === "codex"
                          ? ru
                            ? "Вход через Codex CLI"
                            : "Sign in through Codex CLI"
                          : ru
                            ? "Подключение провайдера"
                            : "Provider connection"
                      : ru
                        ? "Провайдер недоступен"
                        : "Provider unavailable"}
                  </span>
                </div>
                <div className="workspace-provider-actions">
                  {selectedPlugin && selected.id !== "codex" ? (
                    <Link
                      className="workspace-outline"
                      to={`/settings/plugins/${encodeURIComponent(selectedPlugin)}`}
                    >
                      {ru ? "Настройки плагина" : "Plugin settings"}
                    </Link>
                  ) : null}
                  <button
                    type="button"
                    className="workspace-outline"
                    disabled={checking || providers.isFetching}
                    onClick={async () => {
                      setChecking(true);
                      await Promise.allSettled([
                        providers.refetch(),
                        accountActions.current?.checkConnection(),
                      ]);
                      setChecking(false);
                    }}
                  >
                    {checking
                      ? ru
                        ? "Проверка…"
                        : "Checking…"
                      : ru
                        ? "Проверить"
                        : "Check"}
                  </button>
                </div>
              </header>
              {accounts.length > 0 && (
                <div
                  className="flex flex-wrap items-center gap-2"
                  role="group"
                  aria-label={ru ? "Аккаунт провайдера" : "Provider account"}
                >
                  <span className="workspace-model-note">
                    {ru ? "Аккаунт" : "Account"}
                  </span>
                  {accounts.map((account) => (
                    <button
                      type="button"
                      className="workspace-outline aria-pressed:bg-state-active"
                      key={account.value}
                      aria-pressed={account.value === selected.id}
                      onClick={() => setChosenProvider(account.value)}
                    >
                      {account.label}
                    </button>
                  ))}
                </div>
              )}
              <ProviderAccountsSettings
                actionRef={accountActions}
                providerLabel={selectedLabel}
                key={selected.id}
                workspace
                disabled={config.data === undefined}
                selectedProviderId={selected.id}
                onProviderChange={setChosenProvider}
                settingsTarget={
                  connectRequested && scope === null
                    ? connectMachineTarget
                    : accountSettingsTarget
                }
                connectRequested={connectRequested}
                onConnectRequest={() => setConnectRequested(true)}
                onConnectHandled={() => setConnectRequested(false)}
                onScopeChange={setScope}
              />
            </>
          ) : (
            <p role="status">
              {ru
                ? "Выбранный провайдер недоступен. Выберите подключение из списка."
                : "Selected provider unavailable. Select a connection from the list."}
            </p>
          )}
        </div>
      </div>
      <PersistentResponsiveDrawerShell
        desktopCentered
        open={connectRequested && scope === null}
        onOpenChange={(open) => {
          if (!open) setConnectRequested(false);
        }}
        srLabel={ru ? "Подключить аккаунт" : "Connect account"}
        contentClassName="mx-auto workspace-account-dialog-shell"
      >
        <div className="workspace-account-dialog space-y-4">
          <h2 className="text-xl">
            {ru ? "Подключить " : "Connect "}
            {selected ? workspaceProviderLabel(selected.displayName) : ""}
          </h2>
          <p className="text-sm text-muted-foreground">
            {ru
              ? "На какой машине добавить аккаунт?"
              : "Which machine should add this account?"}
          </p>
          <div ref={setConnectMachineTarget} />
          <Button
            type="button"
            variant="outline"
            onClick={() => setConnectRequested(false)}
          >
            {ru ? "Отмена" : "Cancel"}
          </Button>
        </div>
      </PersistentResponsiveDrawerShell>
      <PersistentResponsiveDrawerShell
        desktopCentered
        open={webOpen}
        onOpenChange={(open) => {
          if (!open) closeWeb();
        }}
        srLabel={
          (ru ? "Подключить " : "Connect ") +
          (webProviderCatalog.find(
            (provider) => provider.id === requestedWebProvider,
          )?.label ?? "WEB")
        }
        contentClassName="workspace-provider-settings-dialog workspace-web-account-dialog"
      >
        <header className="workspace-provider-settings-heading">
          <div className="workspace-web-connect-title">
            <ProviderIcon
              providerKind="agent"
              provider={{ id: requestedWebProvider }}
              className="size-7"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-xl">
                {
                  webProviderCatalog.find(
                    (provider) => provider.id === requestedWebProvider,
                  )?.label
                }
              </h2>
              <p>{ru ? "Подключить аккаунт" : "Connect account"}</p>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={ru ? "Закрыть WEB" : "Close WEB"}
            onClick={closeWeb}
          >
            <Icon name="X" />
          </Button>
        </header>
        <div className="workspace-provider-settings-scroll">
          <WebConnectionsSettings
            key={`${requestedWebProvider}:${scope?.expectedHostId ?? ""}`}
            providerId={requestedWebProvider}
            initialHostId={scope?.expectedHostId ?? null}
          />
        </div>
      </PersistentResponsiveDrawerShell>
      <PersistentResponsiveDrawerShell
        desktopCentered
        open={settings}
        onOpenChange={setSettings}
        srLabel={ru ? "Настройки провайдеров" : "Provider settings"}
        contentClassName="workspace-provider-settings-dialog"
      >
        <header className="workspace-provider-settings-heading">
          <h2 className="text-xl">
            {ru ? "Настройки провайдеров" : "Provider settings"}
          </h2>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={
              ru ? "Закрыть настройки провайдеров" : "Close provider settings"
            }
            onClick={() => setSettings(false)}
          >
            <Icon name="X" />
          </Button>
        </header>
        <div
          ref={settingsScroll}
          className="workspace-provider-settings-scroll space-y-6"
          role="region"
          tabIndex={0}
          aria-label={
            ru ? "Содержимое настроек провайдеров" : "Provider settings content"
          }
        >
          <div className="space-y-4" ref={setAccountSettingsTarget} />
          <ProvidersSettingsSection
            collapsible
            disabled={config.data === undefined}
            generalSettings={config.data?.generalSettings ?? defaultAppSettings}
            onGeneralSettingsChange={(patch) => update.mutateAsync(patch)}
            onNavigateAccounts={() => setSettings(false)}
          />
          <Button variant="outline" onClick={() => setSettings(false)}>
            {ru ? "Закрыть" : "Close"}
          </Button>
        </div>
      </PersistentResponsiveDrawerShell>
    </section>
  );
}

function ProviderDirectoryItem({
  provider,
  scope,
  selected,
  ru,
  onClick,
}: {
  provider: ProviderInfo;
  scope: ProviderAccountScope | null;
  selected: boolean;
  ru: boolean;
  onClick: () => void;
}) {
  const registry = useProviderAccountRegistry(
    scope ? { ...scope, providerId: provider.id } : null,
    "directory",
  );
  const data = registry.isSuccess && !registry.isError ? registry.data : null;
  const count = data
    ? profileCounts(data).total
    : provider.id === "codex" && scope && registry.isPending
      ? (previousCodexCount(scope.expectedHostId)?.total ?? null)
      : null;
  return (
    <button
      type="button"
      className="workspace-provider-item"
      aria-pressed={selected}
      onClick={onClick}
    >
      <ProviderIcon
        providerKind="agent"
        provider={provider}
        className="size-6"
        aria-hidden="true"
      />
      <span>
        <b>{workspaceProviderLabel(provider.displayName)}</b>
        {data &&
        (hasUnlistedCodexCli(data) ||
          (provider.id === "chatgpt" &&
            data.policy.host.connected &&
            data.policy.host.compatible)) ? (
          <ConnectionCount registry={data} ru={ru} />
        ) : (
          <small
            className="workspace-provider-count"
            data-ready={count !== null && count > 0}
          >
            <i />
            {count === 0 && /^(?:codex|claude-code|acp-.+)$/u.test(provider.id)
              ? "CLI"
              : count === null
                ? "—"
                : profileCountLabel(count, ru)}
          </small>
        )}
      </span>
    </button>
  );
}

function ConnectionCount({
  registry,
  ru,
}: {
  registry: ProviderAccountRegistryResponse;
  ru: boolean;
}) {
  const { hostId, providerId } = registry;
  const enabled =
    registry.policy.host.connected && registry.policy.host.compatible;
  const status = useQuery({
    ...workspaceConnectionOptions(hostId, providerId),
    enabled,
  });
  const health =
    enabled && !status.isError
      ? status.data?.providers.find((p) => p.providerId === providerId)?.status
      : undefined;
  const { total, ready, native, checking } = profileCounts(registry, health);
  useEffect(() => {
    if (providerId === "codex" && !checking)
      rememberCodexCount(hostId, total, native);
  }, [providerId, hostId, total, native, checking]);
  const count = providerId === "chatgpt" ? Number(health === "ready") : total;
  return (
    <small
      className="workspace-provider-count"
      data-ready={providerId === "codex" ? ready > 0 : count > 0}
    >
      <i />
      {status.isPending && !count
        ? "…"
        : count > 0
          ? profileCountLabel(count, ru)
          : providerId === "codex"
            ? "CLI"
            : ru
              ? "Требуется вход"
              : "Sign in"}
    </small>
  );
}

function readLastProfiles() {
  const saved = new Map<string, string>();
  try {
    for (const { id } of Object.values(subscriptions)) {
      const value = sessionStorage.getItem("bb.workspace.models.profile." + id);
      if (value) saved.set(id, value);
    }
  } catch {}
  return saved;
}
