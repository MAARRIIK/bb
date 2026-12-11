import { experimental_useInterfaceLanguage } from "@get-bb/plugin-sdk/app";
import { UsageLocale, useUsageText } from "./usage-locale.js";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  useRpc,
  experimental_ProviderIcon as ProviderIcon,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  formatRemainingUsage,
  formatUsageReset as formatReset,
  formatUsageResetTimestamp,
  formatUsdCents,
  usageBarColorClass as barColorClass,
} from "./usage-format.js";
import {
  UsageMeasurementDetails,
  UsageObservationWindows,
} from "./usage-measurement.js";
import type { providerUsageRpcContract, UsageRequest } from "./server.js";
import {
  emptyUsageMessage,
  hasReportedUsage,
  offlineUsageMessage,
  UsageFeedback,
  usageFeedbackMessages,
} from "./usage-feedback.js";
import {
  selectUsageMachine,
  type UsageMachine,
  type UsageProvider,
  type ProviderUsage,
  type UsageSnapshot,
  type UsageWindow,
} from "./usage-schema.js";
import {
  currentQuotaTarget,
  mergeQuotaRefresh,
  quotaRefreshRequest,
  quotaRefreshTarget,
  type QuotaRefreshTarget,
} from "./usage-refresh.js";

function SettingsBadge({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 rounded-sm border border-border bg-muted/40 px-1.5 py-0.5 text-2xs leading-none text-subtle-foreground">
      {children}
    </span>
  );
}

interface ProviderConfig {
  name: string;
  providerId: string;
  signInHint: string;
  expiredHint: string;
  provider: UsageProvider;
}

function usageWindowValue(window: UsageWindow): string {
  if (!window.cost) {
    return `${window.usedPercent}% used`;
  }
  return `${formatUsdCents(window.cost.usedUsdCents, true)} / ${formatUsdCents(window.cost.limitUsdCents, false)}`;
}

function UsageWindowRow({ window }: { window: UsageWindow }) {
  const t = useUsageText();
  const reset = formatReset(window.resetsAt);
  const resetTimestamp = formatUsageResetTimestamp(window.resetsAt);
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-foreground">{window.label}</span>
        <span className="text-right text-xs tabular-nums text-muted-foreground">
          {t(formatRemainingUsage(window))} · {t(usageWindowValue(window))}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full",
            barColorClass(window.usedPercent),
          )}
          style={{
            width: `${Math.min(100, Math.max(window.usedPercent, 2))}%`,
          }}
        />
      </div>
      {reset ? <p className="text-xs text-muted-foreground">{reset}</p> : null}
      {resetTimestamp === null ? null : (
        <p className="text-xs text-muted-foreground">{resetTimestamp}</p>
      )}
      <p className="text-xs text-muted-foreground">
        {window.model === null
          ? t("Shared by all models in this account")
          : t(`Model family: ${window.model}`)}
      </p>
    </div>
  );
}

interface ProviderUsageBlockProps {
  account: UsageProvider;
  unavailable: boolean;
  refreshError?: string;
  accountLabel?: string;
  config: ProviderConfig;
  usage: ProviderUsage | undefined;
  isLoading: boolean;
  isError: boolean;
  onQuotaRefresh?: () => void;
}

interface UsageLocation {
  id: string;
  name: string;
  kind: "host" | "source";
  disabled: boolean;
}

function UsageLocationPicker({
  locations,
  selectedLocationId,
  onSelectLocation,
}: {
  locations: readonly UsageLocation[];
  selectedLocationId: string | null;
  onSelectLocation: (locationId: string) => void;
}) {
  const t = useUsageText();
  const selectedLocation =
    locations.find((location) => location.id === selectedLocationId) ??
    locations[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-w-48 gap-1.5"
          aria-label={t("Usage source")}
        >
          <Icon
            name={selectedLocation?.kind === "source" ? "Layers" : "Laptop"}
            className="size-3.5 shrink-0"
          />
          <span className="min-w-0 truncate">
            {selectedLocation?.name ?? "Source"}
          </span>
          <Icon name="ChevronDown" className="size-3.5 shrink-0" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" mobileTitle={t("Usage source")}>
        {locations.map((location) => {
          const connected = !location.disabled;
          return (
            <DropdownMenuItem
              key={location.id}
              disabled={!connected}
              onSelect={() => onSelectLocation(location.id)}
              className="flex items-center gap-2"
            >
              <Icon
                name={location.kind === "source" ? "Layers" : "Laptop"}
                className="size-3.5 shrink-0"
              />
              <span className="min-w-0 flex-1 truncate">{location.name}</span>
              {location.id === selectedLocation?.id ? (
                <Icon name="Check" className="size-3.5 shrink-0" />
              ) : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ProviderUsageBlock({
  account,
  unavailable,
  refreshError,
  accountLabel,
  config,
  usage,
  isLoading,
  isError,
  onQuotaRefresh,
}: ProviderUsageBlockProps) {
  const t = useUsageText();
  const planLabel = usage?.status === "ok" ? usage.planLabel : null;
  const accountEmail =
    accountLabel ?? (usage?.status === "ok" ? usage.accountEmail : null);
  const headingId = useId();
  const showsUsageWindows =
    account.quotaObservation !== undefined ||
    (!isError && usage?.status === "ok" && usage.windows.length > 0);

  return (
    <section
      aria-labelledby={headingId}
      className="space-y-3.5 py-3.5 first:pt-0 last:pb-0"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <span aria-hidden="true" className="mt-0.5 shrink-0">
            <ProviderIcon
              providerKind="agent"
              provider={{ ...config.provider, id: config.providerId }}
              className="size-4"
            />
          </span>
          <div className="min-w-0 flex-1">
            <h3
              id={headingId}
              className="text-sm font-semibold text-foreground"
            >
              {config.name}
            </h3>
            {accountEmail && accountEmail !== config.name ? (
              <p className="truncate text-xs text-muted-foreground">
                {accountEmail}
              </p>
            ) : null}
            {refreshError ? (
              <p className="text-xs text-muted-foreground">
                {refreshError} {t("Showing last update.")}
              </p>
            ) : null}
            <div className="mt-1 text-xs text-muted-foreground">
              <UsageMeasurementDetails
                account={account}
                unavailable={unavailable}
              />
            </div>
            {!showsUsageWindows ? (
              <div className={accountEmail ? "mt-1.5" : undefined}>
                <ProviderUsageBody
                  config={config}
                  usage={usage}
                  isLoading={isLoading}
                  isError={isError}
                />
              </div>
            ) : null}
          </div>
        </div>
        {account.quotaObservation === undefined ? null : (
          <span
            title={
              unavailable
                ? t("This account is unavailable.")
                : account.refreshSupported === true
                  ? t("Refresh this account’s quota.")
                  : account.refreshSupported === false
                    ? t("This source does not support refreshing quota.")
                    : t("Quota refresh availability is unknown.")
            }
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t(
                `Refresh quota for ${account.accountLabel ?? account.quotaObservation.resource.label}`,
              )}
              aria-description={
                unavailable
                  ? t("This account is unavailable.")
                  : account.refreshSupported === true
                    ? t("Refresh this account’s quota.")
                    : account.refreshSupported === false
                      ? t("This source does not support refreshing quota.")
                      : t("Quota refresh availability is unknown.")
              }
              disabled={
                isLoading ||
                unavailable ||
                account.refreshSupported !== true ||
                onQuotaRefresh === undefined
              }
              onClick={onQuotaRefresh}
            >
              {t("Refresh quota")}
            </Button>
          </span>
        )}
        {planLabel ? <SettingsBadge>{planLabel}</SettingsBadge> : null}
      </div>
      {showsUsageWindows ? (
        <div className="pl-6">
          {account.quotaObservation ? (
            <UsageObservationWindows
              unavailable={unavailable}
              account={account}
            />
          ) : (
            <ProviderUsageBody
              config={config}
              usage={usage}
              isLoading={isLoading}
              isError={isError}
            />
          )}
        </div>
      ) : null}
    </section>
  );
}

function UsageResourceGroup({
  config,
  resources,
  isLoading,
  isError,
  onQuotaRefresh,
}: {
  config: ProviderConfig;
  resources: UsageProvider[];
  isLoading: boolean;
  isError: boolean;
  onQuotaRefresh?: (account: UsageProvider) => void;
}) {
  return (
    <div className="py-3.5 first:pt-0 last:pb-0">
      {resources.map((resource) => {
        const email =
          resource.usage?.status === "ok"
            ? (resource.usage.accountEmail ?? resource.accountLabel)
            : resource.accountLabel;
        const usage = resource.usage ?? undefined;
        return (
          <ProviderUsageBlock
            key={resource.id}
            account={resource}
            unavailable={isError}
            refreshError={resource.refreshError}
            accountLabel={email ?? undefined}
            config={config}
            usage={usage}
            isLoading={isLoading}
            isError={isError && usage === undefined}
            onQuotaRefresh={
              onQuotaRefresh === undefined
                ? undefined
                : () => onQuotaRefresh(resource)
            }
          />
        );
      })}
    </div>
  );
}

function ProviderUsageBody({
  config,
  usage,
  isLoading,
  isError,
}: Pick<
  ProviderUsageBlockProps,
  "config" | "usage" | "isLoading" | "isError"
>) {
  const t = useUsageText();
  if (isError) {
    return (
      <p className="text-xs text-muted-foreground">
        {usageFeedbackMessages.unavailable}
      </p>
    );
  }
  if (!usage) {
    return (
      <p className="text-xs text-muted-foreground">
        {isLoading ? t("Loading usage…") : t("Usage not provided.")}
      </p>
    );
  }
  switch (usage.status) {
    case "ok":
      if (usage.windows.length === 0) {
        return (
          <p className="text-xs text-muted-foreground">
            {t("No usage limits reported for this plan.")}
          </p>
        );
      }
      return (
        <div className="space-y-3.5">
          {usage.windows.map((window) => (
            <UsageWindowRow key={window.id} window={window} />
          ))}
        </div>
      );
    case "not_installed":
      return (
        <p className="text-xs text-muted-foreground">
          {t("Not installed on this machine.")}
        </p>
      );
    case "unauthenticated":
      return (
        <p className="text-xs text-muted-foreground">{config.signInHint}</p>
      );
    case "expired":
      return (
        <p className="text-xs text-muted-foreground">{config.expiredHint}</p>
      );
    case "error":
      return <p className="text-xs text-muted-foreground">{usage.message}</p>;
    default:
      return null;
  }
}

export function UsageSettingsContent({
  machines,
  selectedId,
  loading,
  error,
  onSelect,
  onRefresh,
  onQuotaRefresh,
}: {
  machines: UsageMachine[];
  selectedId: string | null;
  loading: boolean;
  error: boolean;
  onSelect: (machineId: string) => void;
  onRefresh: () => void;
  onQuotaRefresh?: (target: QuotaRefreshTarget) => void;
}) {
  const t = useUsageText();
  const selected = selectUsageMachine(machines, selectedId, null);
  const groups = new Map<string, UsageProvider[]>();
  for (const provider of selected?.providers ?? []) {
    if (
      provider.usage?.status === "not_installed" &&
      !provider.quotaObservation
    )
      continue;
    const group = groups.get(provider.providerId);
    if (group) group.push(provider);
    else groups.set(provider.providerId, [provider]);
  }
  const notice =
    selected?.status === "disconnected"
      ? offlineUsageMessage(selected, hasReportedUsage(selected.providers))
      : error || selected?.error
        ? hasReportedUsage(selected?.providers ?? [])
          ? usageFeedbackMessages.refreshFailed
          : usageFeedbackMessages.loadFailed
        : selected === null
          ? loading
            ? usageFeedbackMessages.loading
            : usageFeedbackMessages.noSources
          : groups.size === 0
            ? emptyUsageMessage(selected)
            : null;
  return (
    <section className="@container/usage-settings space-y-3">
      <div
        className={cn(
          machines.length > 1
            ? "flex flex-col gap-3 @min-[36rem]/usage-settings:flex-row @min-[36rem]/usage-settings:justify-between @min-[36rem]/usage-settings:gap-4 @min-[36rem]/usage-settings:items-start"
            : "flex flex-row items-start justify-between gap-4",
        )}
      >
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1.5">
            <h2 className="min-w-0 text-sm font-semibold text-foreground">
              {t("Usage limits")}
            </h2>
          </div>
          <p className="mt-0.5 text-xs leading-snug text-subtle-foreground/75">
            {t("Your provider subscription usage.")}
          </p>
        </div>
        <div className="shrink-0 self-start">
          <div className="flex items-center gap-1">
            {machines.length > 1 ? (
              <UsageLocationPicker
                locations={machines.map((machine) => ({
                  id: machine.id,
                  name: machine.displayName,
                  kind: machine.id.startsWith("source:") ? "source" : "host",
                  disabled: machine.status !== "connected",
                }))}
                selectedLocationId={selected?.id ?? null}
                onSelectLocation={onSelect}
              />
            ) : null}
            <span
              title={
                selected?.providers.some(
                  (account) => account.quotaObservation !== undefined,
                )
                  ? t("Choose an account to refresh quota.")
                  : undefined
              }
            >
              <Button
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground hover:text-foreground"
                disabled={
                  loading ||
                  selected?.providers.some(
                    (account) => account.quotaObservation !== undefined,
                  )
                }
                aria-description={
                  selected?.providers.some(
                    (account) => account.quotaObservation !== undefined,
                  )
                    ? t("Choose an account to refresh quota.")
                    : undefined
                }
                onClick={onRefresh}
                aria-label={
                  loading
                    ? t("Reloading usage data")
                    : selected?.providers.some(
                          (account) => account.quotaObservation !== undefined,
                        )
                      ? t("Choose an account to refresh quota")
                      : t("Reload usage data")
                }
              >
                <Icon
                  name="RotateCcw"
                  className={cn("size-3.5", loading && "animate-spin")}
                />
              </Button>
            </span>
          </div>
        </div>
      </div>
      <div className="rounded-lg border border-border bg-card px-4 py-3.5">
        {notice ? (
          <UsageFeedback
            message={notice}
            loading={notice === usageFeedbackMessages.loading}
            className={groups.size > 0 ? "mb-3" : undefined}
          />
        ) : null}
        <div className="divide-y divide-border">
          {[...groups].map(([id, resources]) => {
            const provider = resources[0]!;
            return (
              <UsageResourceGroup
                key={id}
                config={{
                  name: provider.displayName,
                  providerId: id,
                  signInHint: provider.signInHint,
                  expiredHint: provider.expiredHint,
                  provider,
                }}
                resources={resources}
                isLoading={loading}
                onQuotaRefresh={
                  onQuotaRefresh === undefined || selected === null
                    ? undefined
                    : (account) => {
                        const target = quotaRefreshTarget(selected.id, account);
                        if (target !== undefined) onQuotaRefresh(target);
                      }
                }
                isError={
                  error ||
                  Boolean(selected?.error) ||
                  selected?.status === "disconnected"
                }
              />
            );
          })}
        </div>
      </div>
    </section>
  );
}

interface UsageLoadTarget {
  disposed: () => boolean;
  setMachines: (machines: UsageMachine[]) => void;
  setError: (error: boolean) => void;
}

export async function loadUsage(
  getUsage: (input: UsageRequest) => Promise<UsageSnapshot>,
  selectedId: string | null,
  force: boolean,
  target: UsageLoadTarget,
): Promise<void> {
  target.setError(false);
  try {
    const inventory = await getUsage({
      force: false,
      machineIds: null,
      providerIds: [],
      maxAgeMs: 60_000,
    });
    if (target.disposed()) return;
    target.setMachines(inventory.machines);
    const selected = selectUsageMachine(inventory.machines, selectedId, null);
    const providerIds = [
      ...new Set(selected?.providers.map((provider) => provider.providerId)),
    ];
    if (selected && selected.status === "connected" && providerIds.length > 0) {
      const result = await getUsage({
        force,
        machineIds: [selected.id],
        providerIds,
        maxAgeMs: 60_000,
      });
      if (target.disposed()) return;
      target.setMachines(result.machines);
    }
  } catch {
    if (!target.disposed()) target.setError(true);
  }
}

export async function refreshQuotaAccount(
  getUsage: (input: UsageRequest) => Promise<UsageSnapshot>,
  selected: QuotaRefreshTarget,
  target: {
    disposed: () => boolean;
    currentMachines: () => UsageMachine[];
    setMachines: (machines: UsageMachine[]) => void;
  },
): Promise<void> {
  if (
    target.disposed() ||
    !currentQuotaTarget(target.currentMachines(), selected)
  )
    return;
  try {
    const result = await getUsage(quotaRefreshRequest(selected));
    if (!target.disposed())
      target.setMachines(
        mergeQuotaRefresh(target.currentMachines(), selected, result.machines),
      );
  } catch {
    if (!target.disposed())
      target.setMachines(
        mergeQuotaRefresh(target.currentMachines(), selected, null),
      );
  }
}

export function UsageSettings() {
  const language = experimental_useInterfaceLanguage();
  const rpc = useRpc<typeof providerUsageRpcContract>();
  const [machines, setMachines] = useState<UsageMachine[]>([]);
  const machinesRef = useRef<UsageMachine[]>([]);
  const active = useRef(true);
  const publicationRef = useRef(0);
  const publishMachines = useCallback((next: UsageMachine[]) => {
    machinesRef.current = next;
    setMachines(next);
  }, []);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const forceGeneration = useRef(0);
  useEffect(() => {
    let disposed = false;
    let running = false;
    const force = refresh > forceGeneration.current;
    forceGeneration.current = refresh;
    async function load(force: boolean) {
      if (running) return;
      running = true;
      const publication = ++publicationRef.current;
      setLoading(true);
      try {
        await loadUsage(
          (input) => rpc.call("getUsage", input),
          selectedId,
          force,
          {
            disposed: () => disposed || publicationRef.current !== publication,
            setMachines: publishMachines,
            setError,
          },
        );
      } finally {
        running = false;
        if (!disposed && publicationRef.current === publication)
          setLoading(false);
      }
    }
    void load(force);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(false);
    }, 60_000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [rpc, selectedId, refresh, publishMachines]);
  return (
    <UsageLocale language={language}>
      <UsageSettingsContent
        machines={machines}
        selectedId={selectedId}
        loading={loading}
        error={error}
        onSelect={setSelectedId}
        onRefresh={() => setRefresh((value) => value + 1)}
        onQuotaRefresh={(selected) => {
          const publication = ++publicationRef.current;
          setLoading(true);
          void refreshQuotaAccount(
            (input) => rpc.call("getUsage", input),
            selected,
            {
              disposed: () =>
                !active.current || publicationRef.current !== publication,
              currentMachines: () => machinesRef.current,
              setMachines: publishMachines,
            },
          ).finally(() => {
            if (active.current && publicationRef.current === publication)
              setLoading(false);
          });
        }}
      />
    </UsageLocale>
  );
}
