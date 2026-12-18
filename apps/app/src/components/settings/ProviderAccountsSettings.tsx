import {
  isolatedProfile,
  modelMenuProviderId,
} from "@/lib/subscription-profiles";
import {
  useEffect,
  useImperativeHandle,
  useState,
  useRef,
  type ReactNode,
  type Ref,
} from "react";
import { webProviderCatalog, type QuotaSnapshot } from "@bb/domain";
import { createPortal } from "react-dom";
import { PersistentResponsiveDrawerShell } from "@bb/shared-ui/responsive-overlay";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  providerProfileSignInResponseSchema,
  type ProviderAccountRegistryResponse,
} from "@bb/server-contract";
import { Button } from "@bb/shared-ui/button";
import { Input } from "@bb/shared-ui/input";
import { OptionPicker } from "@/components/pickers/OptionPicker";
import { SettingsSection } from "@/components/ui/settings-section";
import { useHosts } from "@/hooks/queries/host-queries";
import { useSystemProviders } from "@/hooks/queries/system-queries";
import {
  providerAccountRegistryQueryKey,
  useWorkspaceQuota,
  useProviderAccountRegistry,
  type ProviderAccountScope,
} from "@/hooks/queries/provider-account-queries";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";
import { useProviderSignInRecovery } from "@/hooks/useProviderSignInRecovery";
import { sdk } from "@/lib/sdk";
import {
  claudeProfileCommand,
  IsolatedSubscription,
  ProjectAccess,
  LocalProviderLogin,
  subscriptionFor,
} from "./LocalProviderLogin";
import {
  ProviderModelCatalog,
  useKnownClaudeProfiles,
} from "./ProviderModelCatalog";
import {
  QuotaPeriodReading,
  selectCurrentCliQuota,
} from "./QuotaWindowReading";
import { usePrefersReducedMotion } from "@bb/shared-ui/hooks/use-media-query";

const selectionKey = "bb.providerAccounts.selection";
function readSelection(): {
  environmentId: string;
  providerId: string;
  hostId: string;
} | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(selectionKey) ?? "null");
    if (
      value &&
      [value.environmentId, value.providerId, value.hostId].every(
        (id) => typeof id === "string" && id.length > 0 && id.length <= 256,
      )
    )
      return {
        environmentId: value.environmentId,
        providerId: value.providerId,
        hostId: value.hostId,
      };
  } catch {}
  return null;
}
function saveSelection(selection: ReturnType<typeof readSelection>) {
  try {
    if (selection === null) sessionStorage.removeItem(selectionKey);
    else sessionStorage.setItem(selectionKey, JSON.stringify(selection));
  } catch {}
}
export type ProviderAccountActions = {
  createProfile: () => boolean;
  checkConnection: () => Promise<void>;
};
export function ProviderAccountsSettings({
  disabled,
  workspace = false,
  selectedProviderId,
  providerLabel,
  onProviderChange,
  actionRef,
  settingsTarget = null,
  onScopeChange,
  connectRequested = false,
  onConnectRequest,
  onConnectHandled,
}: {
  disabled: boolean;
  workspace?: boolean;
  selectedProviderId?: string;
  providerLabel?: string;
  onProviderChange?: (providerId: string) => void;
  actionRef?: Ref<ProviderAccountActions>;
  settingsTarget?: HTMLElement | null;
  onScopeChange?: (scope: ProviderAccountScope | null) => void;
  connectRequested?: boolean;
  onConnectRequest?: () => void;
  onConnectHandled?: () => void;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const hosts = useHosts();
  const environments = useInfiniteQuery({
    queryKey: ["account-workspaces"],
    queryFn: ({ pageParam, signal }) =>
      sdk.environments.list({ limit: 50, offset: pageParam, signal }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      last.length === 50 ? pages.length * 50 : undefined,
    retry: false,
  });
  const [initialSelection] = useState(readSelection);
  const [environmentId, setEnvironmentId] = useState(
    initialSelection?.environmentId ?? "",
  );
  const [localProviderId, setLocalProviderId] = useState(
    initialSelection?.providerId ?? "",
  );
  const providerId = selectedProviderId ?? localProviderId;
  const setProviderId = onProviderChange ?? setLocalProviderId;
  const [pin, setPin] = useState<{
    environmentId: string;
    hostId: string;
  } | null>(
    initialSelection
      ? {
          environmentId: initialSelection.environmentId,
          hostId: initialSelection.hostId,
        }
      : null,
  );
  useEffect(() => {
    saveSelection(
      pin && environmentId && providerId
        ? { environmentId, providerId, hostId: pin.hostId }
        : null,
    );
  }, [environmentId, providerId, pin]);
  const rows = environments.data?.pages.flat() ?? [];
  const connected =
    hosts.data?.filter((host) => host.status === "connected") ?? [];
  const defaultEnvironment =
    workspace && pin === null && environmentId === "" && connected.length === 1
      ? rows.find(
          (row) => row.hostId === connected[0]?.id && row.status === "ready",
        )
      : undefined;
  if (defaultEnvironment) {
    setEnvironmentId(defaultEnvironment.id);
    setPin({
      environmentId: defaultEnvironment.id,
      hostId: defaultEnvironment.hostId,
    });
  }
  const environment = rows.find((row) => row.id === environmentId);
  const providers = useSystemProviders(
    pin ? { hostId: pin.hostId } : { enabled: false },
  );
  const contextChanged =
    pin !== null &&
    environment !== undefined &&
    pin.hostId !== environment.hostId;
  const contextUnavailable =
    contextChanged ||
    (environmentId !== "" &&
      !environments.isPending &&
      (!environment || environment.status !== "ready"));
  const scope =
    pin?.environmentId === environmentId && providerId
      ? {
          environmentId,
          expectedHostId: pin.hostId,
          providerId,
        }
      : null;
  const chooseEnvironment = (id: string) => {
    const selected = rows.find((row) => row.id === id);
    setPin(selected ? { environmentId: id, hostId: selected.hostId } : null);
    setEnvironmentId(id);
    if (selectedProviderId === undefined) setProviderId("");
  };
  useEffect(() => {
    onScopeChange?.(
      !contextUnavailable && pin?.environmentId === environmentId && providerId
        ? { environmentId, expectedHostId: pin.hostId, providerId }
        : null,
    );
  }, [
    onScopeChange,
    contextUnavailable,
    environmentId,
    pin?.environmentId,
    pin?.hostId,
    providerId,
  ]);
  return (
    <AccountSettingsSection workspace={workspace} ru={ru}>
      <div className="space-y-4">
        {workspace ? (
          <AccountSettingsControls workspace target={settingsTarget}>
            <div data-account-machine="" className="workspace-account-machine">
              <span>{ru ? "Машина" : "Machine"}</span>
              <OptionPicker
                label={ru ? "Машина аккаунтов" : "Account machine"}
                value={pin?.hostId ?? ""}
                className="workspace-form-select"
                contentClassName="workspace-form-menu"
                displayOverride={
                  !pin
                    ? { label: ru ? "Выберите машину" : "Choose a machine" }
                    : undefined
                }
                disabled={disabled || environments.isPending}
                options={(hosts.data ?? []).map((host) => ({
                  value: host.id,
                  label: host.name,
                  disabled: !rows.some(
                    (row) => row.hostId === host.id && row.status === "ready",
                  ),
                  disabledReason: ru
                    ? "На машине нет готовой рабочей папки"
                    : "No ready workspace on this machine",
                }))}
                onChange={(hostId) => {
                  const row =
                    rows.find(
                      (row) =>
                        row.hostId === hostId &&
                        row.status === "ready" &&
                        row.id === environmentId,
                    ) ??
                    rows.find(
                      (row) => row.hostId === hostId && row.status === "ready",
                    );
                  if (row) chooseEnvironment(row.id);
                }}
              />
            </div>
          </AccountSettingsControls>
        ) : null}
        <AccountSettingsControls workspace={workspace} target={null}>
          <div className="workspace-account-scope-fields" data-account-scope="">
            <div className="workspace-web-field">
              <span>
                {ru
                  ? "Где будут храниться профили"
                  : "Where profiles are stored"}
              </span>
              <OptionPicker
                label={ru ? "Окружение аккаунта" : "Account workspace"}
                value={environmentId}
                className="workspace-form-select"
                contentClassName="workspace-form-menu"
                displayOverride={
                  environmentId === ""
                    ? {
                        label: ru ? "Выберите окружение" : "Select a workspace",
                      }
                    : undefined
                }
                onChange={chooseEnvironment}
                disabled={disabled || environments.isPending}
                options={rows
                  .filter((row) => row.status !== "destroyed")
                  .map((row) => ({
                    value: row.id,
                    label: row.name ?? row.branchName ?? row.id,
                    description:
                      hosts.data?.find((host) => host.id === row.hostId)
                        ?.name ?? row.hostId,
                    disabled: row.status !== "ready",
                  }))}
              />
            </div>
            {selectedProviderId === undefined ? (
              <div className="workspace-web-field">
                <span>{ru ? "Провайдер" : "Provider"}</span>
                <OptionPicker
                  label={ru ? "Провайдер аккаунта" : "Account provider"}
                  value={providerId}
                  className="workspace-form-select"
                  contentClassName="workspace-form-menu"
                  displayOverride={
                    providerId === ""
                      ? {
                          label: ru
                            ? "Выберите провайдера"
                            : "Select a provider",
                        }
                      : undefined
                  }
                  onChange={setProviderId}
                  disabled={disabled || !environment || providers.isPending}
                  options={(providers.data ?? []).map((provider) => ({
                    value: provider.id,
                    label: provider.displayName,
                  }))}
                />
              </div>
            ) : null}
            <p className="workspace-account-scope-help">
              {ru
                ? "Сначала выберите окружение на нужной машине, затем провайдера. После этого появятся профили, их входы и кнопка добавления."
                : "Choose a workspace on the machine, then a provider. Profiles, sign-in controls and the add action will appear below."}
            </p>
            {environments.hasNextPage ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={environments.isFetchingNextPage}
                onClick={() => void environments.fetchNextPage()}
              >
                {ru ? "Ещё окружения" : "More workspaces"}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled || environments.isFetching}
              onClick={() => void environments.refetch()}
            >
              {ru ? "Обновить окружения" : "Refresh workspaces"}
            </Button>
          </div>
        </AccountSettingsControls>
        {workspace && !scope ? (
          <div className="space-y-3">
            <div className="workspace-provider-summary">
              {[
                [
                  ru ? "Аккаунты" : "Accounts",
                  "—",
                  ru ? "Выберите машину" : "Choose a machine",
                ],
                [
                  ru ? "Модели" : "Models",
                  "—",
                  ru ? "Общий список провайдера" : "Shared provider catalog",
                ],
                [
                  ru ? "При лимите" : "At limit",
                  ru ? "Спросить" : "Ask",
                  ru
                    ? "без скрытой смены аккаунта"
                    : "no silent account switch",
                ],
              ].map(([label, value, note]) => (
                <div key={label}>
                  <span>{label}</span>
                  <strong>{value}</strong>
                  <small>{note}</small>
                </div>
              ))}
            </div>
            <section className="workspace-accounts-box">
              <header className="workspace-box-head">
                <h2 className="text-base">{ru ? "Аккаунты" : "Accounts"}</h2>
                <span>{providerLabel ?? providerId}</span>
                <button
                  type="button"
                  className="workspace-outline"
                  onClick={onConnectRequest}
                >
                  {ru ? "＋ Добавить аккаунт" : "+ Add account"}
                </button>
              </header>
              <ul
                className="workspace-account-table"
                role="table"
                aria-label={ru ? "Аккаунты" : "Accounts"}
              >
                <li role="row" className="workspace-account-table-head">
                  {[
                    ru ? "Профиль" : "Profile",
                    ru ? "Состояние" : "State",
                    ru ? "За 5 часов" : "5 hours",
                    ru ? "За неделю" : "Week",
                    "",
                  ].map((label) => (
                    <span key={label} role="columnheader">
                      {label}
                    </span>
                  ))}
                </li>
              </ul>
              <p className="workspace-model-note">
                {ru
                  ? "Выберите машину — здесь появятся её аккаунты."
                  : "Choose a machine to see its accounts."}
              </p>
            </section>
            <section className="workspace-model-catalog">
              <header className="workspace-box-head">
                <h3 className="text-base">
                  {ru ? "Модели в меню чата" : "Models in chat menu"}
                </h3>
                <span>{providerLabel ?? providerId}</span>
              </header>
              <p className="workspace-model-note">
                {ru
                  ? "Выберите машину, чтобы открыть общий каталог провайдера."
                  : "Choose a machine to open the shared provider catalog."}
              </p>
            </section>
          </div>
        ) : null}
        {environments.isError ? (
          <p role="alert">
            {ru
              ? "Не удалось загрузить окружения."
              : "Could not load workspaces."}
          </p>
        ) : null}
        {!environments.isPending && rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {ru
              ? "Сначала создайте окружение проекта, затем выберите его здесь."
              : "Create a project workspace first, then select it here."}
          </p>
        ) : null}
        {providers.isError ? (
          <p role="alert">
            {ru
              ? "Не удалось загрузить провайдеры выбранного окружения."
              : "Could not load providers for this workspace."}
          </p>
        ) : null}
        {contextChanged && environment ? (
          <div role="alert" className="space-y-2 text-sm">
            <p>
              {ru
                ? "Окружение перенесено на другую машину. Предыдущая авторизация сохраняет исходную привязку."
                : "This workspace moved to another machine. Existing auth operations keep their original scope."}
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() =>
                setPin({ environmentId, hostId: environment.hostId })
              }
            >
              {ru ? "Использовать новую машину" : "Use the new machine"}
            </Button>
          </div>
        ) : null}
        {scope ? (
          <AccountWorkspace
            availableProviderIds={providers.data?.map((item) => item.id)}
            onSelectProfile={setProviderId}
            signInHint={
              providers.data?.find((item) => item.id === providerId)?.strings
                ?.signInHint
            }
            providerLabel={providerLabel}
            key={JSON.stringify(scope)}
            scope={scope}
            disabled={disabled}
            contextUnavailable={contextUnavailable}
            workspace={workspace}
            actionRef={actionRef}
            settingsTarget={settingsTarget}
            connectRequested={connectRequested}
            onConnectHandled={onConnectHandled}
          />
        ) : null}
      </div>
    </AccountSettingsSection>
  );
}

export function AccountWorkspace({
  availableProviderIds,
  onSelectProfile,
  signInHint,
  scope,
  providerLabel,
  disabled,
  contextUnavailable = false,
  workspace = false,
  actionRef,
  settingsTarget = null,
  connectRequested = false,
  onConnectHandled,
}: {
  connectRequested?: boolean;
  onConnectHandled?: () => void;
  scope: ProviderAccountScope;
  availableProviderIds?: readonly string[];
  onSelectProfile?: (id: string) => void;
  signInHint?: string;
  providerLabel?: string;
  disabled: boolean;
  contextUnavailable?: boolean;
  workspace?: boolean;
  settingsTarget?: HTMLElement | null;
  actionRef?: Ref<ProviderAccountActions>;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const client = useQueryClient();
  const registry = useProviderAccountRegistry(scope, workspace);
  const [currentSettingsOpen, setCurrentSettingsOpen] = useState(false);
  const [limitPolicyOpen, setLimitPolicyOpen] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const isolated = isolatedProfile(scope.providerId)?.name ?? null;
  const subscription = subscriptionFor(modelMenuProviderId(scope.providerId));
  const [showInstructions, setShowInstructions] = useState(false);
  const command = signInHint?.match(
    /^Run `([^`]+)` on the machine to sign in\.$/u,
  )?.[1];
  const [connectName, setConnectName] = useState("");
  const connectProfile = useRef<string | null>(null);
  const connectPending = useRef(false);
  const hostNames = useHosts();
  const accountsElement = useRef<HTMLDivElement>(null);
  const modelsElement = useRef<HTMLDivElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  const hasCurrentConnection =
    workspace &&
    registry.isSuccess &&
    (registry.data.entries.length === 0 ||
      (scope.providerId === "codex" &&
        !registry.data.entries.some((e) => e.profileKind === "current"))) &&
    !webProviderCatalog.some((entry) => entry.id === scope.providerId);
  const fallbackLabel =
    isolated ??
    (scope.providerId === "openrouter"
      ? ru
        ? "Подключение API"
        : "API connection"
      : ru
        ? "Текущий CLI"
        : "Current CLI");
  const currentConnection = useQuery({
    queryKey: ["workspace-current-cli", scope.expectedHostId, scope.providerId],
    queryFn: ({ signal }) =>
      sdk.system.providerStates({
        hostId: scope.expectedHostId,
        providerId: scope.providerId,
        signal,
      }),
    enabled:
      hasCurrentConnection &&
      !disabled &&
      !contextUnavailable &&
      registry.data.policy.host.connected &&
      registry.data.policy.host.compatible,
    retry: false,
    staleTime: 60_000,
    gcTime: workspace ? 300_000 : 0,
  });
  const currentState =
    currentConnection.isEnabled && !currentConnection.isError
      ? currentConnection.data?.providers.find(
          (provider) => provider.providerId === scope.providerId,
        )
      : undefined;
  const chatGPT = scope.providerId === "chatgpt";
  const connectionLabel = chatGPT
    ? (currentState?.accountEmail ?? "ChatGPT")
    : fallbackLabel;
  const currentReady =
    hasCurrentConnection &&
    !contextUnavailable &&
    currentState?.status === "ready";
  const trackQuota =
    currentReady ||
    (workspace &&
      registry.isSuccess &&
      registry.data.entries.length > 0 &&
      !contextUnavailable &&
      registry.data.policy.host.connected &&
      registry.data.policy.host.compatible);
  const currentQuotaInventory = useWorkspaceQuota(trackQuota && !disabled);
  const currentQuota = currentReady
    ? selectCurrentCliQuota(
        currentQuotaInventory.data?.snapshots ?? [],
        scope.expectedHostId,
        scope.providerId,
      )
    : undefined;
  const [quotaNow, setQuotaNow] = useState(Date.now);
  useEffect(() => {
    if (!trackQuota) return;
    const timer = window.setInterval(() => setQuotaNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, [trackQuota]);
  function profileQuota(
    entry: ProviderAccountRegistryResponse["entries"][number],
  ) {
    const inventory = currentQuotaInventory.data;
    if (
      !trackQuota ||
      disabled ||
      !currentQuotaInventory.isSuccess ||
      inventory?.availability !== "ready" ||
      entry.revokedAt !== null ||
      entry.removedAt !== null ||
      entry.requiresSignIn
    )
      return;
    const links = inventory.profileLinks?.filter(
      (link) =>
        link.accountRef === entry.accountRef &&
        link.revision === entry.revision,
    );
    if (links?.length !== 1) return;
    const matches = inventory.snapshots.filter(
      (s) =>
        s.snapshotId === links[0]?.snapshotId &&
        s.target.machineId === entry.hostId &&
        s.target.providerId === entry.providerId &&
        s.target.accountKey !== null,
    );
    return matches.length === 1 ? matches[0] : undefined;
  }
  const currentQuotaAvailable =
    currentQuotaInventory.isSuccess &&
    currentQuotaInventory.data?.availability === "ready" &&
    currentQuota?.status === "observed" &&
    currentQuota.refreshError === null &&
    currentReady;
  const profiles = useQuery({
    queryKey: [
      "account-profiles",
      scope.environmentId,
      scope.expectedHostId,
      scope.providerId,
    ],
    queryFn: async ({ signal }) => {
      const result = await sdk.providers.experimental_accountProfiles.list({
        expectedHostId: scope.expectedHostId,
        environmentId: scope.environmentId,
        providerId: scope.providerId,
        signal,
      });
      if (result.hostId !== scope.expectedHostId)
        throw new Error("The selected account workspace changed");
      return result;
    },
    enabled: registry.data?.capabilities.isolatedProfiles === true,
    staleTime: 15_000,
    retry: false,
    gcTime: workspace ? 300_000 : 0,
  });
  const [error, setError] = useState<string | null>(null);
  const {
    reference: startRequest,
    remember,
    run,
    observe,
  } = useProviderSignInRecovery(scope, profiles.data);
  const [revokeTarget, setRevokeTarget] = useState<string | null>(null);
  const action = useMutation({
    mutationFn: async (operation: () => Promise<void>) => {
      setError(null);
      await operation();
    },
    onError: () =>
      setError(
        ru
          ? "Операция недоступна. Обновите состояние и проверьте выбранное окружение."
          : "Operation unavailable. Refresh and check the selected workspace.",
      ),
    onSuccess: async () => {
      await client.invalidateQueries({
        queryKey: [
          "workspace-account-models",
          scope.environmentId,
          scope.expectedHostId,
          scope.providerId,
        ],
        refetchType: "none",
      });
      await registry.refetch();
      if (registry.data?.capabilities.isolatedProfiles)
        await profiles.refetch();
    },
    gcTime: 0,
  });
  const refreshing =
    workspace &&
    registry.data !== undefined &&
    (registry.isFetching || registry.isPaused);
  const busy = disabled || action.isPending || contextUnavailable || refreshing;
  const change = (operation: () => Promise<void>) => action.mutate(operation);
  const claude = scope.providerId === "claude-code";
  const family =
    subscription === "kimi-code"
      ? "kimi"
      : subscription === "qwen-code"
        ? "qwen"
        : "agy";
  const localProfile =
    workspace &&
    !registry.data?.capabilities.isolatedProfiles &&
    (claude || !!subscription);
  const localDisabled =
    disabled ||
    contextUnavailable ||
    !registry.data?.policy.host.connected ||
    !registry.data.policy.host.compatible ||
    (claude
      ? registry.data.policy.host.platform === "win32"
      : registry.data.policy.host.platform !== "darwin");
  const closeConnect = () => {
    setConnectOpen(false);
    onConnectHandled?.();
  };
  const canCreate =
    !busy &&
    registry.data?.capabilities.isolatedProfiles === true &&
    registry.data.policy.host.compatible &&
    (!workspace ||
      !run ||
      ["captured", "logged_out", "failed", "cancelled", "expired"].includes(
        run.state,
      ));
  const createProfile = () => {
    if (!canCreate) return false;
    if (workspace) {
      if (
        !startRequest ||
        (run &&
          ["captured", "logged_out", "cancelled", "expired"].includes(
            run.state,
          ))
      ) {
        connectProfile.current = null;
        setConnectName("");
      }
      if (
        startRequest?.displayName &&
        startRequest.operation === undefined &&
        (!run ||
          !["captured", "logged_out", "cancelled", "expired"].includes(
            run.state,
          ))
      ) {
        connectProfile.current = startRequest.profileId;
        setConnectName(startRequest.displayName);
      }
      setConnectOpen(true);
      return true;
    }
    change(async () => {
      await sdk.providers.experimental_accountProfiles.create({
        expectedHostId: scope.expectedHostId,
        environmentId: scope.environmentId,
        providerId: scope.providerId,
      });
    });
    return true;
  };
  useImperativeHandle(actionRef, () => ({
    createProfile,
    async checkConnection() {
      if (disabled || contextUnavailable || action.isPending) return;
      const options = { cancelRefetch: false };
      await Promise.all([
        registry.refetch(options),
        profiles.isEnabled && profiles.refetch(options),
        currentConnection.isEnabled && currentConnection.refetch(options),
        currentQuotaInventory.isEnabled &&
          currentQuotaInventory.refetch(options),
      ]);
    },
  }));
  const saveRegistry = (next: ProviderAccountRegistryResponse) => {
    client.setQueryData(providerAccountRegistryQueryKey(scope), next);
  };
  const finishProfileName = async () => {
    if (!workspace || !startRequest?.displayName) return;
    const latest = await sdk.providers.experimental_accountRegistry.list(scope);
    if (
      latest.hostId !== scope.expectedHostId ||
      latest.providerId !== scope.providerId
    )
      throw new Error("Account context changed");
    const entry = latest.entries.find(
      (entry) => entry.profileId === startRequest.profileId,
    );
    if (!entry) throw new Error("Captured account unavailable");
    saveRegistry(
      await sdk.providers.experimental_accountRegistry.rename({
        ...scope,
        accountRef: entry.accountRef,
        displayName: startRequest.displayName,
      }),
    );
  };
  const recoveryControls = (
    <AuthRunControls
      key="auth-recovery"
      reference={startRequest}
      run={run}
      observe={observe}
      change={change}
      busy={disabled || action.isPending}
      onCapture={workspace ? finishProfileName : undefined}
      captureAllowed={
        !contextUnavailable &&
        registry.data?.policy.host.connected === true &&
        registry.data.policy.host.compatible
      }
    />
  );
  if (registry.isPending)
    return (
      <div className="space-y-4">
        {recoveryControls}
        <p role="status">{ru ? "Загрузка аккаунтов…" : "Loading accounts…"}</p>
        <PersistentResponsiveDrawerShell
          desktopCentered
          open={connectRequested}
          onOpenChange={(open) => {
            if (!open) onConnectHandled?.();
          }}
          srLabel={ru ? "Подключить аккаунт" : "Connect account"}
          contentClassName="mx-auto workspace-account-dialog-shell"
        >
          <div className="workspace-account-dialog">
            <h2 className="text-xl">
              {ru ? "Подключить аккаунт" : "Connect account"}
            </h2>
            <p role="status">
              {ru
                ? "Проверяем доступность входа…"
                : "Checking sign-in availability…"}
            </p>
            <Button type="button" onClick={onConnectHandled}>
              {ru ? "Отмена" : "Cancel"}
            </Button>
          </div>
        </PersistentResponsiveDrawerShell>
      </div>
    );
  if (registry.isError || !registry.data)
    return (
      <div className="space-y-2">
        {recoveryControls}
        <p role="alert">
          {ru
            ? "Реестр аккаунтов недоступен. Требуется доступ владельца и исходное окружение."
            : "Account registry unavailable. Owner access and the original workspace are required."}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void registry.refetch()}
        >
          {ru ? "Повторить" : "Retry"}
        </Button>
      </div>
    );
  const data =
    scope.providerId === "codex"
      ? {
          ...registry.data,
          entries: registry.data.entries.filter(
            (e) =>
              e.profileKind !== "registered" ||
              (!e.requiresSignIn &&
                e.revokedAt === null &&
                !(
                  run?.state === "logged_out" && run.profileId === e.profileId
                )),
          ),
        }
      : registry.data;
  const visibleProfiles = (profiles.data?.profiles ?? []).filter(
    (p) =>
      scope.providerId !== "codex" ||
      (p.state !== "revoked" &&
        !(run?.state === "logged_out" && run.profileId === p.profileId)),
  );
  const connected = (id: string) =>
    scope.providerId === "codex" &&
    data.entries.some(
      (e) => e.profileId === id && e.removedAt === null && !e.requiresSignIn,
    );
  const showModels = () => {
    setCurrentSettingsOpen(false);
    modelsElement.current?.scrollIntoView?.({
      block: "start",
      behavior: reducedMotion ? "auto" : "smooth",
    });
  };
  return (
    <div className={workspace ? "space-y-3" : "space-y-4"}>
      {recoveryControls}
      {refreshing && (
        <small role="status">
          {registry.isPaused
            ? ru
              ? "Нет сети. Показаны сохранённые данные."
              : "Offline. Showing cached data."
            : ru
              ? "Проверяем актуальность аккаунтов…"
              : "Checking accounts…"}
        </small>
      )}
      {workspace ? (
        <ProviderModelCatalog
          scope={scope}
          registry={data}
          unavailable={disabled || action.isPending || contextUnavailable}
          ru={ru}
          presentation="overview"
          currentLabel={chatGPT ? connectionLabel : undefined}
          hasCurrentConnection={hasCurrentConnection}
          currentConnection={currentReady}
          onShowAccounts={() =>
            accountsElement.current?.scrollIntoView?.({
              block: "start",
              behavior: reducedMotion ? "auto" : "smooth",
            })
          }
          onShowModels={showModels}
          onShowLimitPolicy={() => setLimitPolicyOpen(true)}
        />
      ) : null}
      <div ref={accountsElement}>
        <AccountContentSection workspace={workspace}>
          {workspace ? (
            <header className="workspace-box-head">
              <h2 className="text-base">{ru ? "Аккаунты" : "Accounts"}</h2>
              <span>{providerLabel ?? scope.providerId}</span>
              {!data.capabilities.isolatedProfiles &&
                scope.providerId !== "claude-code" && (
                  <button
                    type="button"
                    className="workspace-outline"
                    aria-expanded={showInstructions}
                    onClick={() => setShowInstructions((open) => !open)}
                  >
                    {subscription
                      ? ru
                        ? "Вход в аккаунт"
                        : "Account sign-in"
                      : ru
                        ? "Как подключить"
                        : "How to connect"}
                  </button>
                )}
              {(localProfile || data.capabilities.isolatedProfiles) && (
                <button
                  type="button"
                  className="workspace-outline"
                  disabled={!localProfile && !canCreate}
                  onClick={
                    localProfile ? () => setConnectOpen(true) : createProfile
                  }
                >
                  {ru ? "＋ Добавить аккаунт" : "+ Add account"}
                </button>
              )}
            </header>
          ) : null}
          {workspace &&
          !data.capabilities.isolatedProfiles &&
          showInstructions ? (
            subscription ? (
              isolated ? (
                <IsolatedSubscription
                  key={JSON.stringify(scope)}
                  existing={isolated}
                  family={family}
                  ru={ru}
                  hostId={scope.expectedHostId}
                  disabled={localDisabled}
                />
              ) : (
                <LocalProviderLogin
                  key={JSON.stringify(scope)}
                  login={{ subscription }}
                  ru={ru}
                  hostId={scope.expectedHostId}
                  disabled={
                    disabled ||
                    contextUnavailable ||
                    !data.policy.host.connected ||
                    !data.policy.host.compatible
                  }
                />
              )
            ) : (
              <p className="workspace-model-note">
                {scope.providerId === "openrouter" ? (
                  ru ? (
                    "На выбранной машине откройте Настройки → Плагины → OpenRouter и сохраните ключ API."
                  ) : (
                    "Save your API key in Settings → Plugins → OpenRouter on the selected machine."
                  )
                ) : command ? (
                  <>
                    {ru
                      ? "В терминале выбранной машины выполните "
                      : "On the selected machine run "}
                    <code>{command}</code>
                    {ru
                      ? " и следуйте инструкциям входа."
                      : " and follow the sign-in instructions."}
                  </>
                ) : ru &&
                  (!signInHint || signInHint.startsWith("Sign in to ")) ? (
                  `Войдите в ${providerLabel ?? scope.providerId} на выбранной машине.`
                ) : (
                  signInHint || "Sign in on the selected machine."
                )}
                {ru ? " Затем нажмите «Проверить»." : " Then select Check."}
              </p>
            )
          ) : null}
          <AccountSettingsControls
            workspace={workspace}
            target={workspace ? null : settingsTarget}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted-foreground">
                {data.policy.host.connected
                  ? ru
                    ? "Машина подключена"
                    : "Machine connected"
                  : ru
                    ? "Машина отключена"
                    : "Machine disconnected"}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={busy || registry.isFetching}
                onClick={() =>
                  change(async () => {
                    await registry.refetch();
                    if (profiles.isEnabled) await profiles.refetch();
                  })
                }
              >
                {ru ? "Обновить" : "Refresh"}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={!canCreate}
                onClick={createProfile}
              >
                {ru ? "Создать профиль" : "Create profile"}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={
                  busy ||
                  !data.capabilities.registryMetadata ||
                  data.defaultAccountRef === null
                }
                onClick={() =>
                  change(async () =>
                    saveRegistry(
                      await sdk.providers.experimental_accountRegistry.setDefault(
                        {
                          ...scope,
                          accountRef: null,
                        },
                      ),
                    ),
                  )
                }
              >
                {ru ? "Сбросить выбор по умолчанию" : "Clear default"}
              </Button>
            </div>
          </AccountSettingsControls>
          {!workspace && !data.capabilities.accountBinding ? (
            <p className="text-sm text-muted-foreground">
              {ru
                ? "Этот провайдер не поддерживает изолированные аккаунты. Его подключение остаётся в настройках плагина."
                : "This provider does not support isolated accounts. Manage its connection in plugin settings."}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <ul
            className={
              workspace ? "workspace-account-table" : "divide-y divide-border"
            }
            role={workspace ? "table" : undefined}
            aria-label={workspace ? (ru ? "Аккаунты" : "Accounts") : undefined}
          >
            {workspace ? (
              <li role="row" className="workspace-account-table-head">
                {[
                  ru ? "Профиль" : "Profile",
                  ru ? "Состояние" : "State",
                  ru ? "За 5 часов" : "5 hours",
                  ru ? "За неделю" : "Week",
                  "",
                ].map((label) => (
                  <span key={label} role="columnheader">
                    {label}
                  </span>
                ))}
              </li>
            ) : null}
            {hasCurrentConnection ? (
              <li role="row" className="workspace-account-table-row">
                <div role="cell">
                  <strong>{connectionLabel}</strong>
                  <small>
                    {chatGPT
                      ? ru
                        ? "Вход через ChatGPT"
                        : "Sign in with ChatGPT"
                      : (currentState?.accountEmail ??
                        (isolated
                          ? ru
                            ? "Изолированный профиль"
                            : "Isolated profile"
                          : ru
                            ? "Без переноса авторизации"
                            : "Existing authentication"))}
                  </small>
                </div>
                <div role="cell">
                  <span
                    className="workspace-account-state"
                    data-ready={currentReady}
                  >
                    {currentReady
                      ? ru
                        ? "Готов"
                        : "Ready"
                      : currentState?.status === "unauthenticated" ||
                          currentState?.status === "expired"
                        ? ru
                          ? "Нужен вход"
                          : "Sign-in required"
                        : ru
                          ? "Статус недоступен"
                          : "Status unavailable"}
                  </span>
                  <small>
                    {currentState?.planLabel ??
                      (ru ? "Нативное подключение" : "Native connection")}
                  </small>
                </div>
                {(["five-hour", "weekly"] as const).map((kind) => (
                  <div role="cell" key={kind}>
                    <QuotaPeriodReading
                      snapshot={currentQuota}
                      period={kind}
                      now={quotaNow}
                      available={currentQuotaAvailable}
                      ru={ru}
                    />
                  </div>
                ))}
                <div role="cell">
                  <button
                    type="button"
                    className="workspace-outline"
                    disabled={busy}
                    onClick={() => setCurrentSettingsOpen(true)}
                    aria-label={
                      (ru ? "Настройки " : "Settings ") + connectionLabel
                    }
                  >
                    ⋯
                  </button>
                </div>
              </li>
            ) : null}
            {[...data.entries]
              .sort(
                (left, right) =>
                  Number(right.isDefault) - Number(left.isDefault) ||
                  left.createdAt - right.createdAt ||
                  left.bindingId.localeCompare(right.bindingId),
              )
              .map((entry) => (
                <AccountRegistryRow
                  key={entry.accountRef}
                  entry={entry}
                  quota={profileQuota(entry)}
                  now={quotaNow}
                  workspace={workspace}
                  ru={ru}
                >
                  <form
                    className="flex flex-wrap items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const name = new FormData(event.currentTarget).get(
                        "displayName",
                      );
                      if (typeof name !== "string") return;
                      change(async () =>
                        saveRegistry(
                          await sdk.providers.experimental_accountRegistry.rename(
                            {
                              ...scope,
                              accountRef: entry.accountRef,
                              displayName: name.trim() || null,
                            },
                          ),
                        ),
                      );
                    }}
                  >
                    <Input
                      name="displayName"
                      aria-label={ru ? "Название аккаунта" : "Account name"}
                      defaultValue={entry.displayName ?? ""}
                      maxLength={120}
                      className="max-w-64"
                      disabled={busy}
                    />
                    <span className="text-xs text-muted-foreground">
                      {entry.revokedAt !== null
                        ? ru
                          ? "Доступ отозван"
                          : "Revoked"
                        : entry.removedAt !== null
                          ? ru
                            ? "Скрыт"
                            : "Hidden"
                          : entry.requiresSignIn
                            ? ru
                              ? "Требуется вход"
                              : "Sign-in required"
                            : entry.isDefault
                              ? ru
                                ? "По умолчанию"
                                : "Default"
                              : ru
                                ? "Доступен"
                                : "Available"}
                    </span>
                    <Button
                      type="submit"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                    >
                      {ru ? "Сохранить имя" : "Save name"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={
                        busy ||
                        entry.revokedAt !== null ||
                        entry.removedAt !== null ||
                        entry.isDefault
                      }
                      onClick={() =>
                        change(async () =>
                          saveRegistry(
                            await sdk.providers.experimental_accountRegistry.setDefault(
                              { ...scope, accountRef: entry.accountRef },
                            ),
                          ),
                        )
                      }
                    >
                      {ru ? "По умолчанию" : "Set default"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={
                        busy ||
                        (entry.removedAt !== null && entry.revokedAt !== null)
                      }
                      onClick={() =>
                        change(async () =>
                          saveRegistry(
                            await sdk.providers.experimental_accountRegistry[
                              entry.removedAt === null ? "remove" : "restore"
                            ]({ ...scope, accountRef: entry.accountRef }),
                          ),
                        )
                      }
                    >
                      {entry.removedAt === null
                        ? ru
                          ? "Скрыть"
                          : "Hide"
                        : ru
                          ? "Вернуть"
                          : "Restore"}
                    </Button>
                  </form>
                </AccountRegistryRow>
              ))}
          </ul>
          {workspace &&
          data.capabilities.isolatedProfiles &&
          data.entries.length === 0 &&
          !hasCurrentConnection ? (
            <p className="workspace-model-note">
              {ru
                ? "У этого поставщика ещё нет профилей."
                : "This provider has no profiles yet."}
            </p>
          ) : null}
          {workspace && scope.providerId === "claude-code" && currentReady ? (
            <ProviderModelCatalog
              scope={scope}
              registry={data}
              unavailable={disabled || action.isPending || contextUnavailable}
              ru={ru}
              presentation="profiles"
              currentConnection
            />
          ) : null}
          {workspace ? (
            <p className="workspace-account-note">
              {isolated
                ? ru
                  ? "Вход и лимиты относятся только к выбранному профилю."
                  : "Sign-in and limits apply only to the selected profile."
                : !data.capabilities.isolatedProfiles
                  ? ru
                    ? "Данные входа и лимиты относятся к основному подключению машины."
                    : "Sign-in and limits cover the default machine connection."
                  : ru
                    ? "У каждого аккаунта отдельный вход и лимиты. Квота отображается только при наличии данных этого профиля."
                    : "Each account has its own sign-in and limits. Quotas require data for that profile."}
            </p>
          ) : null}
        </AccountContentSection>
      </div>
      {workspace ? (
        <div ref={modelsElement}>
          <ProviderModelCatalog
            scope={scope}
            providerLabel={providerLabel}
            registry={data}
            unavailable={disabled || action.isPending || contextUnavailable}
            ru={ru}
            currentConnection={currentReady}
            hasCurrentConnection={hasCurrentConnection}
          />
        </div>
      ) : null}
      {workspace ? (
        <PersistentResponsiveDrawerShell
          desktopCentered
          open={connectOpen || connectRequested}
          onOpenChange={(open) => {
            setConnectOpen(open);
            if (!open) onConnectHandled?.();
          }}
          srLabel={ru ? "Добавить аккаунт" : "Add account"}
          contentClassName="mx-auto workspace-account-dialog-shell"
        >
          {localProfile ? (
            (connectOpen || connectRequested) && (
              <div
                className="workspace-account-dialog space-y-4"
                key={JSON.stringify(scope)}
              >
                <button
                  type="button"
                  className="workspace-dialog-close"
                  aria-label={
                    ru ? "Закрыть добавление аккаунта" : "Close add account"
                  }
                  onClick={closeConnect}
                >
                  ×
                </button>
                <h2 className="text-xl">
                  {ru ? "Добавить аккаунт" : "Add account"}
                  {claude ? " Claude Code" : ""}
                </h2>
                <p>
                  {ru ? "Машина: " : "Machine: "}
                  {hostNames.data?.find(
                    (host) => host.id === scope.expectedHostId,
                  )?.name ?? (ru ? "Выбранная машина" : "Selected machine")}
                </p>
                {localDisabled && (
                  <p role="status">
                    {claude
                      ? ru
                        ? "Выберите подключённую машину с macOS или Linux."
                        : "Select a connected macOS or Linux machine."
                      : ru
                        ? "Выберите подключённый Mac с Docker Desktop."
                        : "Select a connected Mac with Docker Desktop."}
                  </p>
                )}
                {claude ? (
                  <ClaudeLocalProfile
                    ru={ru}
                    scope={scope}
                    registry={data}
                    disabled={localDisabled}
                  />
                ) : (
                  <IsolatedSubscription
                    existing={null}
                    availableProviderIds={availableProviderIds}
                    onSelectProfile={
                      onSelectProfile &&
                      ((id) => {
                        closeConnect();
                        onSelectProfile(id);
                      })
                    }
                    family={family}
                    ru={ru}
                    hostId={scope.expectedHostId}
                    disabled={localDisabled}
                  />
                )}
                <div className="workspace-dialog-actions">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={closeConnect}
                  >
                    {ru ? "Отмена" : "Cancel"}
                  </Button>
                </div>
              </div>
            )
          ) : (
            <form
              className="workspace-account-dialog space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  !canCreate ||
                  !connectName.trim() ||
                  !data.policy.signIn.publicStartEnabled ||
                  connectPending.current
                )
                  return;
                connectPending.current = true;
                change(() =>
                  (async () => {
                    let id = connectProfile.current;
                    if (!id) {
                      const created =
                        await sdk.providers.experimental_accountProfiles.create(
                          {
                            ...scope,
                            ...(scope.providerId === "codex"
                              ? { displayName: connectName.trim() }
                              : {}),
                          },
                        );
                      if (
                        created.hostId !== scope.expectedHostId ||
                        created.providerId !== scope.providerId
                      )
                        throw new Error("Account context changed");
                      id = created.profileId;
                      connectProfile.current = id;
                    }
                    const selected =
                      startRequest?.profileId === id &&
                      startRequest.operation === undefined
                        ? { ...startRequest, displayName: connectName.trim() }
                        : {
                            profileId: id,
                            clientRequestId: crypto.randomUUID(),
                            displayName: connectName.trim(),
                          };
                    remember(selected);
                    observe(
                      await sdk.providers.experimental_accountProfiles.signIn.start(
                        {
                          environmentId: scope.environmentId,
                          expectedHostId: scope.expectedHostId,
                          profileId: id,
                          clientRequestId: selected.clientRequestId,
                        },
                      ),
                      selected,
                    );
                    setConnectOpen(false);
                    onConnectHandled?.();
                  })().finally(() => {
                    connectPending.current = false;
                  }),
                );
              }}
            >
              <button
                type="button"
                className="workspace-dialog-close"
                aria-label={
                  ru ? "Закрыть добавление аккаунта" : "Close add account"
                }
                onClick={() => {
                  setConnectOpen(false);
                  onConnectHandled?.();
                }}
              >
                ×
              </button>
              <h2 className="text-xl">
                {ru ? "Добавить аккаунт " : "Add account "}
                {providerLabel ?? scope.providerId}
              </h2>
              <p className="text-sm text-muted-foreground">
                {ru ? "Машина: " : "Machine: "}
                {hostNames.data?.find(
                  (host) => host.id === scope.expectedHostId,
                )?.name ?? (ru ? "Выбранная машина" : "Selected machine")}
              </p>
              <label className="block space-y-2 text-sm">
                <span>{ru ? "Название аккаунта" : "Account name"}</span>
                <Input
                  value={connectName}
                  maxLength={100}
                  placeholder={ru ? "Например, Рабочий" : "For example, Work"}
                  onChange={(event) => setConnectName(event.target.value)}
                  disabled={busy}
                />
              </label>
              <p className="text-sm text-muted-foreground">
                {ru
                  ? "Откроется отдельный вход. Уже подключённые аккаунты сохранят свои сессии."
                  : "A separate sign-in will open. Existing accounts keep their sessions."}
              </p>
              {!data.policy.signIn.publicStartEnabled ? (
                <p role="status" className="text-sm">
                  {ru
                    ? "Вход в дополнительные аккаунты недоступен в текущей конфигурации сервера."
                    : "Additional account sign-in is unavailable in the current server configuration."}
                </p>
              ) : null}
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
              <div className="workspace-dialog-actions">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setConnectOpen(false);
                    onConnectHandled?.();
                  }}
                >
                  {ru ? "Отмена" : "Cancel"}
                </Button>
                <Button
                  type="submit"
                  disabled={
                    !canCreate ||
                    !connectName.trim() ||
                    !data.policy.signIn.publicStartEnabled
                  }
                >
                  {ru ? "Войти" : "Sign in"}
                </Button>
              </div>
            </form>
          )}
        </PersistentResponsiveDrawerShell>
      ) : null}
      <PersistentResponsiveDrawerShell
        desktopCentered
        open={currentSettingsOpen && !contextUnavailable}
        onOpenChange={setCurrentSettingsOpen}
        srLabel={ru ? "Настройки аккаунта" : "Account settings"}
        contentClassName="mx-auto workspace-account-dialog-shell"
      >
        <div className="workspace-account-dialog">
          <button
            type="button"
            className="workspace-dialog-close"
            onClick={() => setCurrentSettingsOpen(false)}
            aria-label={
              ru ? "Закрыть настройки аккаунта" : "Close account settings"
            }
          >
            ×
          </button>
          <h2 className="text-xl">
            {ru ? "Настройки аккаунта" : "Account settings"}
          </h2>
          <p>{providerLabel ?? scope.providerId}</p>
          <label>
            {ru ? "Профиль" : "Profile"}
            <Input readOnly value={connectionLabel} />
          </label>
          {chatGPT ? (
            <p>
              {ru
                ? "Управляйте входом в настройках плагина ChatGPT."
                : "Manage sign-in in ChatGPT plugin settings."}
            </p>
          ) : isolated ? (
            <ProjectAccess
              key={JSON.stringify([family, scope.expectedHostId, isolated])}
              family={family}
              hostId={scope.expectedHostId}
              name={isolated}
              disabled={localDisabled}
              ru={ru}
            />
          ) : (
            <p>
              {ru
                ? "Используется текущий вход CLI на выбранной машине."
                : "Uses the existing CLI sign-in on the selected machine."}
            </p>
          )}
          <div className="workspace-dialog-actions">
            <Button
              variant="outline"
              onClick={() => setCurrentSettingsOpen(false)}
            >
              {ru ? "Закрыть" : "Close"}
            </Button>
            <Button disabled={!currentReady || busy} onClick={showModels}>
              {ru ? "Модели" : "Models"}
            </Button>
          </div>
        </div>
      </PersistentResponsiveDrawerShell>
      <PersistentResponsiveDrawerShell
        desktopCentered
        open={limitPolicyOpen}
        onOpenChange={setLimitPolicyOpen}
        srLabel={ru ? "При исчерпании лимита" : "At usage limit"}
        contentClassName="mx-auto workspace-account-dialog-shell"
      >
        <div className="workspace-account-dialog">
          <button
            type="button"
            className="workspace-dialog-close"
            onClick={() => setLimitPolicyOpen(false)}
            aria-label={ru ? "Закрыть настройку лимита" : "Close limit policy"}
          >
            ×
          </button>
          <h2 className="text-xl">
            {ru ? "При исчерпании лимита" : "At usage limit"}
          </h2>
          <label>
            <input type="radio" checked readOnly />
            {ru ? "Спросить" : "Ask"}
          </label>
          <p>
            {ru
              ? "Аккаунт меняется только по вашему явному выбору. У каждого профиля отдельный вход и лимиты."
              : "Account changes require your explicit selection. Each profile has its own sign-in and limits."}
          </p>
          <div className="workspace-dialog-actions">
            <Button variant="outline" onClick={() => setLimitPolicyOpen(false)}>
              {ru ? "Закрыть" : "Close"}
            </Button>
          </div>
        </div>
      </PersistentResponsiveDrawerShell>
      {profiles.isError ? (
        <p role="alert">
          {ru
            ? "Список профилей недоступен. Аккаунт не был заменён."
            : "Profiles unavailable. No account was substituted."}
        </p>
      ) : null}
      <div data-workspace-profile-auth={workspace || undefined}>
        {workspace && visibleProfiles.length > 0 ? (
          <h3 className="text-sm font-semibold">
            {ru ? "Входы профилей" : "Profile sign-ins"}
          </h3>
        ) : null}
        <ul className="divide-y divide-border">
          {visibleProfiles.map((profile) => (
            <li
              key={profile.profileId}
              className="flex flex-wrap items-center gap-2 py-3"
            >
              <span
                className="min-w-0 flex-1 truncate text-sm"
                title={profile.profileId}
              >
                {data.entries.find(
                  (entry) => entry.profileId === profile.profileId,
                )?.displayName ??
                  (startRequest?.profileId === profile.profileId
                    ? startRequest.displayName
                    : undefined) ??
                  profile.displayName ??
                  (ru ? "Новый аккаунт" : "New account")}
              </span>
              <span className="text-xs text-muted-foreground">
                {connected(profile.profileId)
                  ? ru
                    ? "Подключён"
                    : "Connected"
                  : ru
                    ? {
                        registered: "Создан",
                        unavailable: "Недоступен",
                        revoking: "Отзыв выполняется",
                        revoked: "Доступ отозван",
                      }[profile.state]
                    : profile.state}
              </span>
              {!connected(profile.profileId) && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={
                      busy ||
                      !data.policy.signIn.publicStartEnabled ||
                      profile.state !== "registered" ||
                      (run === null && startRequest?.runId !== undefined) ||
                      (run !== null &&
                        ![
                          "captured",
                          "logged_out",
                          "failed",
                          "cancelled",
                          "expired",
                        ].includes(run.state))
                    }
                    onClick={() => {
                      const selected =
                        startRequest?.profileId === profile.profileId &&
                        startRequest.operation === undefined &&
                        run === null
                          ? startRequest
                          : {
                              profileId: profile.profileId,
                              clientRequestId: crypto.randomUUID(),
                            };
                      remember(selected);
                      change(async () => {
                        const next =
                          await sdk.providers.experimental_accountProfiles.signIn.start(
                            {
                              environmentId: scope.environmentId,
                              expectedHostId: scope.expectedHostId,
                              ...selected,
                            },
                          );
                        observe(next, selected);
                      });
                    }}
                  >
                    {ru ? "Войти" : "Sign in"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={
                      busy ||
                      profile.state !== "registered" ||
                      !data.policy.host.compatible
                    }
                    onClick={() =>
                      change(async () => {
                        await sdk.providers.captureCurrentAccount({
                          environmentId: scope.environmentId,
                          providerId: scope.providerId,
                          expectedHostId: scope.expectedHostId,
                          accountProfile: {
                            kind: "registered",
                            profileId: profile.profileId,
                          },
                        });
                      })
                    }
                  >
                    {ru ? "Подтвердить аккаунт" : "Capture account"}
                  </Button>
                </>
              )}
              <Button
                size="sm"
                variant="ghost"
                disabled={
                  !data.policy.logout.supported ||
                  busy ||
                  profile.state !== "registered" ||
                  (run !== null &&
                    ![
                      "captured",
                      "logged_out",
                      "failed",
                      "cancelled",
                      "expired",
                    ].includes(run.state) &&
                    !(
                      scope.providerId === "codex" &&
                      run.state === "waiting" &&
                      run.profileId === profile.profileId &&
                      startRequest?.runId === run.runId &&
                      startRequest.profileId === profile.profileId &&
                      run.operation === undefined
                    )) ||
                  (run === null && startRequest?.runId !== undefined)
                }
                onClick={() =>
                  change(async () => {
                    const api = sdk.providers.experimental_accountProfiles;
                    if (run?.state === "waiting") {
                      if (
                        run.profileId !== profile.profileId ||
                        run.runId !== startRequest?.runId ||
                        run.operation !== undefined
                      )
                        return;
                      const cancelled = await api.signIn.cancel({
                        runId: run.runId,
                      });
                      observe(cancelled, startRequest);
                      if (
                        !["cancelled", "expired", "failed"].includes(
                          cancelled.state,
                        )
                      )
                        return;
                    }
                    const req =
                      startRequest?.profileId === profile.profileId &&
                      startRequest.operation === "logout" &&
                      run === null
                        ? startRequest
                        : {
                            profileId: profile.profileId,
                            clientRequestId: crypto.randomUUID(),
                            operation: "logout" as const,
                          };
                    remember(req);
                    let out = await api.logout({
                      ...scope,
                      profileId: profile.profileId,
                      clientRequestId: req.clientRequestId,
                    });
                    observe(out, req);
                    const selected = { ...req, runId: out.runId };
                    for (
                      let attempt = 0;
                      attempt < 10 &&
                      ["starting", "closing"].includes(out.state);
                      attempt++
                    ) {
                      await new Promise((resolve) => setTimeout(resolve, 500));
                      out = await api.signIn.continue({
                        runId: selected.runId,
                      });
                      observe(out, selected);
                    }
                  })
                }
              >
                {ru ? "Выйти" : "Log out"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || profile.state === "revoked"}
                onClick={() => setRevokeTarget(profile.profileId)}
              >
                {ru ? "Отозвать доступ" : "Revoke access"}
              </Button>
            </li>
          ))}
        </ul>
        {revokeTarget ? (
          <div
            role="group"
            aria-label={ru ? "Подтверждение отзыва" : "Confirm revocation"}
            className="space-y-2 text-sm"
          >
            <p>
              {ru
                ? "Отзыв навсегда запрещает этому профилю новые запуски. Это не выход из аккаунта."
                : "Revocation permanently denies new launches for this profile. It does not log out."}
            </p>
            <Button
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() =>
                change(async () => {
                  await sdk.providers.experimental_accountProfiles.revoke({
                    ...scope,
                    profileId: revokeTarget,
                  });
                  setRevokeTarget(null);
                })
              }
            >
              {ru ? "Подтвердить отзыв" : "Confirm revoke"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setRevokeTarget(null)}
            >
              {ru ? "Отмена" : "Cancel"}
            </Button>
          </div>
        ) : null}
        {!data.policy.signIn.publicStartEnabled &&
        data.capabilities.isolatedProfiles ? (
          <p className="text-sm text-muted-foreground">
            {ru ? "Вход пока недоступен: " : "Sign-in unavailable: "}
            {
              {
                provider_unsupported: ru
                  ? "провайдер не поддерживает этот способ входа"
                  : "this provider does not support this sign-in method",
                host_disconnected: ru
                  ? "машина отключена"
                  : "machine disconnected",
                host_protocol_incompatible: ru
                  ? "обновите подключённую машину"
                  : "update the connected machine",
                host_platform_unknown: ru
                  ? "не удалось определить систему машины"
                  : "machine platform is unknown",
                host_platform_unsupported: ru
                  ? "вход на этой системе ещё не поддерживается"
                  : "sign-in is not supported on this platform yet",
                public_start_disabled: ru
                  ? "вход ещё не открыт в этой версии"
                  : "sign-in is not enabled in this version",
              }[data.policy.signIn.startBlocker ?? "public_start_disabled"]
            }
          </p>
        ) : null}
        {data.capabilities.isolatedProfiles ? (
          <p className="text-xs text-muted-foreground">
            {ru
              ? "Квота отображается только при совпадении аккаунта и источника данных."
              : "Quota requires a matching account and data source."}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function AccountSettingsControls({
  workspace,
  target,
  children,
}: {
  workspace: boolean;
  target: HTMLElement | null;
  children: ReactNode;
}) {
  return workspace
    ? target
      ? createPortal(children, target)
      : null
    : children;
}

function AccountSettingsSection({
  workspace,
  ru,
  children,
}: {
  workspace: boolean;
  ru: boolean;
  children: ReactNode;
}) {
  return workspace ? (
    <div className="workspace-account-settings">{children}</div>
  ) : (
    <SettingsSection
      title={ru ? "Профили аккаунтов" : "Account profiles"}
      description={
        ru
          ? "Отдельные профили на выбранной машине. Удаление из списка и отзыв доступа — разные действия."
          : "Isolated profiles on the selected machine. Hiding an account and revoking access are separate actions."
      }
    >
      {children}
    </SettingsSection>
  );
}

function AccountContentSection({
  workspace,
  children,
}: {
  workspace: boolean;
  children: ReactNode;
}) {
  return workspace ? (
    <section className="workspace-accounts-box">{children}</section>
  ) : (
    <>{children}</>
  );
}

type AuthRecovery = ReturnType<typeof useProviderSignInRecovery>;
function AuthRunControls({
  reference: startRequest,
  run,
  observe,
  change,
  busy,
  captureAllowed,
  onCapture,
}: {
  onCapture?: () => Promise<void>;
  reference: AuthRecovery["reference"];
  run: AuthRecovery["run"];
  observe: AuthRecovery["observe"];
  change: (operation: () => Promise<void>) => void;
  busy: boolean;
  captureAllowed: boolean;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const labels: Record<NonNullable<AuthRecovery["run"]>["state"], string> = {
    preparing: "Подготовка",
    reserved: "Ожидает запуска",
    dispatching: "Запускается",
    starting: "Запускается",
    waiting: "Ожидает подтверждения",
    closing: "Завершение",
    awaiting_capture: "Готово к подтверждению",
    capturing: "Проверка аккаунта",
    captured: "Вход подтверждён",
    logged_out: "Выход подтверждён",
    cancelled: "Отменено",
    expired: "Время истекло",
    failed: "Не удалось завершить",
    uncertain: "Требуется проверка состояния",
  };
  return (
    <>
      {" "}
      {!run && startRequest?.runId ? (
        <div className="space-y-2 text-sm">
          <p>
            {ru
              ? "Сохранена незавершённая операция с аккаунтом. Проверьте её состояние."
              : "An unfinished account operation was saved. Check its state."}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() =>
              change(async () =>
                observe(
                  await sdk.providers.experimental_accountProfiles.signIn.status(
                    { runId: startRequest.runId! },
                  ),
                ),
              )
            }
          >
            {startRequest.operation === "logout"
              ? ru
                ? "Восстановить выход"
                : "Resume logout"
              : ru
                ? "Восстановить вход"
                : "Resume sign-in"}
          </Button>
        </div>
      ) : null}
      {run ? (
        <div className="space-y-2 text-sm" role="status">
          <p>
            {run.operation === "logout"
              ? ru
                ? "Выход: "
                : "Logout: "
              : ru
                ? "Вход: "
                : "Sign-in: "}
            {ru ? labels[run.state] : run.state}
          </p>
          {run.prompt &&
          providerProfileSignInResponseSchema.safeParse(run).success ? (
            <div className="space-y-2">
              <a
                className="underline"
                href={run.prompt.verificationUrl}
                target="_blank"
                rel="noreferrer"
              >
                {run.prompt.kind === "browser"
                  ? ru
                    ? "Войти через браузер"
                    : "Sign in with browser"
                  : ru
                    ? "Открыть страницу входа"
                    : "Open sign-in page"}
              </a>
              {run.prompt.kind === "device-code" ? (
                <p>
                  <code>{run.prompt.userCode}</code>
                </p>
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                change(async () =>
                  observe(
                    await sdk.providers.experimental_accountProfiles.signIn.continue(
                      { runId: run.runId },
                    ),
                  ),
                )
              }
            >
              {ru ? "Проверить состояние" : "Check status"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={
                busy || !captureAllowed || run.state !== "awaiting_capture"
              }
              onClick={() =>
                change(async () => {
                  await sdk.providers.experimental_accountProfiles.signIn.capture(
                    { runId: run.runId },
                  );
                  await onCapture?.();
                  observe(
                    await sdk.providers.experimental_accountProfiles.signIn.status(
                      { runId: run.runId },
                    ),
                  );
                })
              }
            >
              {ru ? "Завершить подтверждение" : "Finish capture"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={
                busy ||
                [
                  "captured",
                  "logged_out",
                  "cancelled",
                  "expired",
                  "failed",
                ].includes(run.state)
              }
              onClick={() =>
                change(async () =>
                  observe(
                    await sdk.providers.experimental_accountProfiles.signIn.cancel(
                      { runId: run.runId },
                    ),
                  ),
                )
              }
            >
              {run.operation === "logout"
                ? ru
                  ? "Отменить выход"
                  : "Cancel logout"
                : ru
                  ? "Отменить вход"
                  : "Cancel sign-in"}
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}
function AccountRegistryRow({
  entry,
  quota,
  now,
  workspace,
  ru,
  children,
}: {
  entry: ProviderAccountRegistryResponse["entries"][number];
  quota: QuotaSnapshot | undefined;
  now: number;
  workspace: boolean;
  ru: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (!workspace) return <li className="py-3">{children}</li>;
  const name =
    entry.displayName ??
    (entry.providerId === "codex" && entry.profileId
      ? (ru ? "Профиль · " : "Profile · ") +
        entry.profileId.replace(/^profile_/, "").slice(0, 8)
      : entry.profileId) ??
    (ru ? "Текущий аккаунт" : "Current account");
  const state =
    entry.revokedAt !== null
      ? ru
        ? "Доступ отозван"
        : "Revoked"
      : entry.removedAt !== null
        ? ru
          ? "Скрыт"
          : "Hidden"
        : entry.requiresSignIn
          ? ru
            ? "Нужен вход"
            : "Sign-in required"
          : ru
            ? "Готов"
            : "Available";
  return (
    <li role="row" className="workspace-account-table-row">
      <div role="cell">
        <strong>{name}</strong>
        <small>
          {entry.isDefault
            ? ru
              ? "Для новых диалогов"
              : "For new conversations"
            : ru
              ? "Отдельный профиль"
              : "Separate profile"}
        </small>
      </div>
      <div role="cell">
        <span
          className="workspace-account-state"
          data-ready={
            !entry.requiresSignIn &&
            entry.revokedAt === null &&
            entry.removedAt === null
          }
        >
          {state}
        </span>
        <small>
          {quota
            ? quota.sourceLabel
            : ru
              ? "Нет квоты профиля"
              : "No profile quota"}
        </small>
      </div>
      {(["five-hour", "weekly"] as const).map((period) => (
        <div role="cell" key={period}>
          <QuotaPeriodReading
            snapshot={quota}
            period={period}
            now={now}
            available={
              quota?.status === "observed" && quota.refreshError === null
            }
            ru={ru}
          />
        </div>
      ))}
      <div role="cell">
        <button
          type="button"
          className="workspace-outline"
          aria-label={(ru ? "Настройки " : "Settings ") + name}
          onClick={() => setOpen(true)}
        >
          ⋯
        </button>
      </div>
      <PersistentResponsiveDrawerShell
        desktopCentered
        open={open}
        onOpenChange={setOpen}
        srLabel={(ru ? "Настройки " : "Settings ") + name}
        contentClassName="mx-auto workspace-account-dialog-shell"
      >
        <div className="workspace-account-dialog space-y-4">
          <button
            type="button"
            className="workspace-dialog-close"
            onClick={() => setOpen(false)}
            aria-label={
              ru ? "Закрыть настройки аккаунта" : "Close account settings"
            }
          >
            ×
          </button>
          <h2 className="text-lg font-semibold">{name}</h2>
          {children}
          <Button
            type="button"
            variant="outline"
            onClick={() => setOpen(false)}
          >
            {ru ? "Закрыть" : "Close"}
          </Button>
        </div>
      </PersistentResponsiveDrawerShell>
    </li>
  );
}

function ClaudeLocalProfile({
  ru,
  scope,
  registry,
  disabled,
}: {
  ru: boolean;
  scope: ProviderAccountScope;
  registry: ProviderAccountRegistryResponse;
  disabled: boolean;
}) {
  const hostId = scope.expectedHostId;
  const profiles = useKnownClaudeProfiles(scope, registry);
  const [confirmed, setConfirmed] = useState(false);
  const [name, setName] = useState("");
  const existing = profiles.some((p) => p.id === name);
  const valid = /^[a-z][a-z0-9_-]{0,31}$/.test(name) && name !== "default";
  return (
    <section className="space-y-2">
      <label>
        {ru ? "Имя профиля" : "Profile name"}
        <input
          className="workspace-form-input"
          value={name}
          placeholder="work"
          disabled={disabled}
          maxLength={32}
          onChange={(event) => {
            setName(event.target.value);
            setConfirmed(false);
          }}
          aria-invalid={!!name && !valid}
        />
      </label>
      {existing && (
        <label>
          <input
            type="checkbox"
            checked={confirmed}
            disabled={disabled}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          {ru
            ? "Войти повторно в существующий профиль. Это может заменить текущий вход."
            : "Sign in again to this existing profile. This may replace its login."}
        </label>
      )}
      {existing && !confirmed ? (
        <p>
          {ru
            ? "Для нового аккаунта выберите другое имя."
            : "Choose another name for a new account."}
        </p>
      ) : valid ? (
        <>
          <p className="workspace-model-note">
            {existing
              ? ru
                ? "Повторный вход изменит только выбранный профиль."
                : "Sign in again for the selected profile only."
              : ru
                ? "Откройте вход здесь или выполните команду ниже на выбранной машине. Если папка уже существует, обновите список моделей и подтвердите повторный вход или выберите другое имя."
                : "Start sign-in here or run the command on the selected machine. If the folder exists, refresh the models and confirm signing in again or choose another name."}
          </p>
          <LocalProviderLogin
            key={JSON.stringify([hostId, name])}
            login={{ claudeProfile: name, reconnect: existing && confirmed }}
            hostId={hostId}
            ru={ru}
            disabled={disabled}
          />
          <code className="block break-all select-all">
            {claudeProfileCommand(name, existing && confirmed)}
          </code>
          <p className="workspace-model-note">
            {ru
              ? "После обновления каталога в новом диалоге откройте меню модели Claude Code и выберите профиль в поле «Аккаунт». Для каждого аккаунта используйте отдельное имя и отдельный диалог."
              : "After the catalog updates, choose the profile in the Account field of the Claude Code model menu in a new chat. Use a distinct name and chat per account."}
          </p>
        </>
      ) : (
        <p role={name ? "alert" : undefined}>
          {ru
            ? "Начните с латинской буквы. Допустимы строчные буквы, цифры, дефис и подчёркивание. Имя default занято."
            : "Use lowercase letters, digits, hyphens or underscores, starting with a letter. The name default is reserved."}
        </p>
      )}
    </section>
  );
}
