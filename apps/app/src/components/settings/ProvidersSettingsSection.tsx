import { useState } from "react";
import { useInterfaceTranslation } from "@/lib/interface-language";
import { Link } from "react-router-dom";
import { workspaceProviderDirectory } from "@/views/workspace-provider-directory";
import { workspaceProviderLabel } from "@/views/workspace-provider-label";
import { arrayMove } from "@dnd-kit/sortable";
import {
  defaultAppSettings,
  IDLE_PROVIDER_SESSION_TIMEOUT_MINUTES,
  type AppSettings,
  type CompletedTurnDisplay,
  type ProviderInfo,
} from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "@bb/shared-ui/coarse-pointer-sizing";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { Switch } from "@bb/shared-ui/switch";
import {
  SettingsBadge,
  SettingsRow,
  SettingsRowList,
  SettingsSection,
  SettingsWithControl,
} from "@/components/ui/settings-section";
import { WorkspaceAwareProviderIcon as ProviderIcon } from "@/views/WorkspaceProviderIcon";
import { useSetProviderEnabled } from "@/hooks/mutations/provider-mutations";
import {
  useSystemProviderCatalog,
  useSystemProviders,
} from "@/hooks/queries/system-queries";
import {
  SETTINGS_DROPDOWN_CONTENT_CLASS,
  SETTINGS_DROPDOWN_TRIGGER_CLASS,
} from "./settings-dropdown";
import {
  SortableSettingsRowList,
  useSortableSettingsRow,
} from "./sortable-settings-rows";

function idleTimeoutLabel(minutes: number, ru = false): string {
  return minutes === 0
    ? ru
      ? "Сразу"
      : "ASAP"
    : ru
      ? `${minutes} мин`
      : `${minutes} minutes`;
}

interface ProvidersSettingsSectionProps {
  collapsible?: boolean;
  disabled: boolean;
  generalSettings: AppSettings;
  onNavigateAccounts?: () => void;
  onGeneralSettingsChange: (
    patch: Partial<AppSettings>,
  ) => Promise<unknown> | void;
}

function applyProviderOrder(
  providers: readonly ProviderInfo[],
  ids: readonly string[] | null,
): readonly ProviderInfo[] {
  if (
    ids === null ||
    providers.length !== ids.length ||
    providers.some((provider) => !ids.includes(provider.id))
  ) {
    return providers;
  }
  const providersById = new Map(
    providers.map((provider) => [provider.id, provider]),
  );
  return ids.flatMap((id) => {
    const provider = providersById.get(id);
    return provider === undefined ? [] : [provider];
  });
}

export function reorderProviderIds(
  ids: readonly string[],
  activeId: string,
  overId: string,
): string[] | null {
  const activeIndex = ids.indexOf(activeId);
  const overIndex = ids.indexOf(overId);
  if (activeIndex === -1 || overIndex === -1 || activeIndex === overIndex) {
    return null;
  }
  return arrayMove([...ids], activeIndex, overIndex);
}

function withProviderCompletedTurnDisplay(
  settings: AppSettings,
  provider: ProviderInfo,
  display: CompletedTurnDisplay,
): Pick<AppSettings, "providerCompletedTurnDisplay"> {
  const overrides = Object.fromEntries(
    Object.entries(settings.providerCompletedTurnDisplay).filter(
      ([providerId]) => providerId !== provider.id,
    ),
  );
  return {
    providerCompletedTurnDisplay:
      display === provider.completedTurnDisplay
        ? overrides
        : { ...overrides, [provider.id]: display },
  };
}

function ProviderRowIcon({
  provider,
}: {
  provider: Pick<ProviderInfo, "id" | "logoUrl"> &
    Partial<Pick<ProviderInfo, "icon" | "strings">>;
}) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center">
      <ProviderIcon
        providerKind="agent"
        provider={provider}
        className={COARSE_POINTER_ICON_SIZE_CLASS}
      />
    </span>
  );
}

function ProviderActionsMenu({
  provider,
  enabled,
  isDefault,
  disabled,
  onToggle,
  onMakeDefault,
}: {
  provider: Pick<ProviderInfo, "displayName">;
  enabled: boolean;
  isDefault: boolean;
  disabled: boolean;
  onToggle: () => void;
  onMakeDefault: (() => void) | null;
}) {
  const { t } = useInterfaceTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-8 shrink-0 text-muted-foreground data-[state=open]:bg-state-active data-[state=open]:text-foreground"
          aria-label={`Actions for ${provider.displayName}`}
        >
          <Icon name="MoreHorizontal" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" mobileTitle={provider.displayName}>
        {enabled ? (
          <DropdownMenuCheckboxItem
            checked={isDefault}
            disabled={disabled || onMakeDefault === null}
            onCheckedChange={(checked) => {
              if (checked) onMakeDefault?.();
            }}
          >
            {t("Default")}
          </DropdownMenuCheckboxItem>
        ) : null}
        <DropdownMenuItem
          disabled={disabled}
          onSelect={onToggle}
          variant={enabled ? "destructive" : "default"}
        >
          {t(enabled ? "Disable" : "Enable")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface SortableProviderRowProps {
  disabled: boolean;
  generalSettings: AppSettings;
  index: number;
  onGeneralSettingsChange: ProvidersSettingsSectionProps["onGeneralSettingsChange"];
  provider: ProviderInfo;
  onDisable: () => void;
}

function SortableProviderRow({
  disabled,
  generalSettings,
  index,
  onGeneralSettingsChange,
  provider,
  onDisable,
}: SortableProviderRowProps) {
  const { t } = useInterfaceTranslation();
  const { setNodeRef, style, isDragging, handle } = useSortableSettingsRow({
    id: provider.id,
    disabled,
    label: provider.displayName,
  });
  const isDefault =
    generalSettings.defaultProviderId === provider.id ||
    (generalSettings.defaultProviderId === null && index === 0);

  return (
    <SettingsRow
      ref={setNodeRef}
      style={style}
      className={cn(
        "group/provider-row",
        isDragging && "relative z-10 rounded-md bg-card opacity-90 shadow-lift",
      )}
    >
      {handle}
      <ProviderRowIcon provider={provider} />
      <span className="min-w-0 flex-1 truncate font-medium">
        {workspaceProviderLabel(provider.displayName)}
      </span>
      {!provider.available ? (
        <SettingsBadge>{t("Unavailable")}</SettingsBadge>
      ) : isDefault ? (
        <SettingsBadge>{t("Default")}</SettingsBadge>
      ) : null}
      <ProviderActionsMenu
        provider={provider}
        enabled
        isDefault={isDefault}
        disabled={disabled}
        onToggle={onDisable}
        onMakeDefault={
          provider.available
            ? () => {
                void onGeneralSettingsChange({
                  defaultProviderId: provider.id,
                });
              }
            : null
        }
      />
    </SettingsRow>
  );
}

interface CompletedTurnDisplayRowProps {
  disabled: boolean;
  generalSettings: AppSettings;
  onGeneralSettingsChange: ProvidersSettingsSectionProps["onGeneralSettingsChange"];
  provider: ProviderInfo;
}

function CompletedTurnDisplayRow({
  disabled,
  generalSettings,
  onGeneralSettingsChange,
  provider,
}: CompletedTurnDisplayRowProps) {
  const display =
    generalSettings.providerCompletedTurnDisplay[provider.id] ??
    provider.completedTurnDisplay;
  return (
    <SettingsRow>
      <ProviderRowIcon provider={provider} />
      <span className="min-w-0 flex-1 truncate font-medium">
        {workspaceProviderLabel(provider.displayName)}
      </span>
      <Switch
        checked={display === "collapse"}
        disabled={disabled}
        aria-label={`Collapse finished ${provider.displayName} turns`}
        onCheckedChange={(checked) =>
          void onGeneralSettingsChange(
            withProviderCompletedTurnDisplay(
              generalSettings,
              provider,
              checked ? "collapse" : "flat",
            ),
          )
        }
      />
    </SettingsRow>
  );
}

export function ProvidersSettingsSection({
  collapsible = false,
  disabled,
  generalSettings,
  onGeneralSettingsChange,
  onNavigateAccounts,
}: ProvidersSettingsSectionProps) {
  const { t, language } = useInterfaceTranslation();
  const ru = language === "ru";
  const providersQuery = useSystemProviders();
  const catalogQuery = useSystemProviderCatalog();
  const setEnabled = useSetProviderEnabled();
  const catalog = catalogQuery.data ?? [];
  const disabledProviders = catalog.filter(
    (provider) => !provider.enabled || !provider.pluginEnabled,
  );
  const controlsDisabled = disabled || setEnabled.isPending;
  const serverProviders: ProviderInfo[] = providersQuery.data ?? [];
  const [optimisticOrder, setOptimisticOrder] = useState<string[] | null>(null);
  const providers = applyProviderOrder(serverProviders, optimisticOrder);
  const ids = providers.map((provider) => provider.id);
  const directory = workspaceProviderDirectory(providers);
  const setupProviders = workspaceProviderDirectory(catalog).connections.filter(
    (provider) =>
      provider.enabled && provider.pluginEnabled && !ids.includes(provider.id),
  );
  const renderProvider = (provider: ProviderInfo) => (
    <SortableProviderRow
      key={provider.id}
      disabled={controlsDisabled}
      onDisable={() =>
        setEnabled.mutate({ providerId: provider.id, enabled: false })
      }
      generalSettings={generalSettings}
      index={ids.indexOf(provider.id)}
      onGeneralSettingsChange={onGeneralSettingsChange}
      provider={provider}
    />
  );

  const handleReorder = (activeId: string, overId: string): void => {
    const next = reorderProviderIds(ids, activeId, overId);
    if (next === null) return;
    setOptimisticOrder(next);
    let write: Promise<unknown> | void;
    try {
      write = onGeneralSettingsChange({
        providerOrder: next,
      });
    } catch {
      setOptimisticOrder(null);
      return;
    }
    void Promise.resolve(write)
      .catch(() => undefined)
      .finally(() => setOptimisticOrder(null));
  };

  return (
    <>
      <SettingsSection
        collapsible={collapsible}
        title="Providers"
        description="Choose which agents you use in AI. Drag to reorder them in provider pickers."
      >
        {providersQuery.isPending ? (
          <p className="text-sm text-muted-foreground">Loading providers…</p>
        ) : providers.length === 0 && catalog.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No providers available. Install a provider plugin in Settings →
            Plugins.
          </p>
        ) : (
          <SortableSettingsRowList
            ids={ids}
            disabled={disabled}
            onReorder={handleReorder}
          >
            <h3 className="pb-2 text-xs font-medium text-muted-foreground">
              {ru ? "Подключения" : "Connections"}
            </h3>
            {directory.connections.map(renderProvider)}
            {setupProviders.map((provider) => (
              <SettingsRow key={provider.id}>
                <span className="-ml-2 w-7 shrink-0" aria-hidden="true" />
                <ProviderRowIcon provider={provider.info ?? provider} />
                <span className="min-w-0 flex-1 truncate font-medium">
                  {workspaceProviderLabel(provider.displayName)}
                </span>
                <SettingsBadge>
                  {ru ? "Требуется настройка" : "Setup required"}
                </SettingsBadge>
                <Link
                  className="text-sm underline"
                  to={`/settings/plugins/${encodeURIComponent(provider.pluginId)}`}
                >
                  {ru ? "Настроить" : "Set up"}
                </Link>
              </SettingsRow>
            ))}
            <h3 className="pt-4 pb-2 text-xs font-medium text-muted-foreground">
              WEB
            </h3>
            {directory.web.map(({ catalog: entry, provider }) =>
              provider ? (
                renderProvider(provider)
              ) : disabledProviders.some(
                  (row) => row.id === entry.id,
                ) ? null : (
                <SettingsRow key={entry.id}>
                  <span className="-ml-2 w-7 shrink-0" aria-hidden="true" />
                  <ProviderRowIcon provider={{ id: entry.id, logoUrl: null }} />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {entry.label}
                  </span>
                  <Link
                    className="text-sm underline"
                    onClick={onNavigateAccounts}
                    to={`/workspace/models?connect=web&webProvider=${entry.id}`}
                  >
                    {ru ? "Настроить WEB" : "Set up WEB"}
                  </Link>
                </SettingsRow>
              ),
            )}
            {disabledProviders.map((provider) => (
              <SettingsRow key={provider.id} className="text-muted-foreground">
                <span className="-ml-2 w-7 shrink-0" aria-hidden="true" />
                <span className="shrink-0 opacity-60 grayscale">
                  <ProviderRowIcon provider={provider.info ?? provider} />
                </span>
                <span className="min-w-0 flex-1 truncate font-medium">
                  {provider.displayName}
                </span>
                <SettingsBadge>{t("Disabled")}</SettingsBadge>
                <ProviderActionsMenu
                  provider={provider}
                  enabled={false}
                  isDefault={false}
                  disabled={controlsDisabled}
                  onToggle={() =>
                    setEnabled.mutate({
                      providerId: provider.id,
                      enabled: true,
                    })
                  }
                  onMakeDefault={null}
                />
              </SettingsRow>
            ))}
          </SortableSettingsRowList>
        )}
      </SettingsSection>
      <SettingsSection
        collapsible={collapsible}
        title={ru ? "Аккаунты" : "Accounts"}
      >
        <p className="mb-3 text-sm text-muted-foreground">
          {ru
            ? "Добавление аккаунтов, вход и выбор профиля — в одном месте."
            : "Add accounts, sign in and choose profiles in one place."}
        </p>
        <Link
          className="workspace-outline inline-flex"
          to="/workspace/models"
          onClick={onNavigateAccounts}
        >
          {ru ? "Открыть модели и аккаунты" : "Open models and accounts"}{" "}
          <Icon name="ArrowRight" className="size-4" />
        </Link>
      </SettingsSection>
      <SettingsSection
        collapsible={collapsible}
        title={ru ? "Поведение агентов" : "Configuration"}
      >
        <div className="space-y-5">
          <SettingsWithControl
            label="Allow faster service tiers"
            description="Turn this off to use the default service tier for all new turns, including those from queued messages and automations."
          >
            <Switch
              checked={generalSettings.allowFastServiceTier}
              disabled={disabled}
              onCheckedChange={(enabled) =>
                void onGeneralSettingsChange({
                  allowFastServiceTier: enabled,
                })
              }
              aria-label={t("Allow faster service tiers")}
            />
          </SettingsWithControl>
          <SettingsWithControl
            label="Release idle agent sessions"
            description="Stop agents that have been idle this long to free memory. Threads keep their history and pick up on your next message. Checked every 5 minutes."
          >
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className={SETTINGS_DROPDOWN_TRIGGER_CLASS}
                  disabled={disabled}
                  aria-label={t("Release idle agent sessions")}
                >
                  {idleTimeoutLabel(
                    generalSettings.idleProviderSessionTimeoutMinutes,
                    ru,
                  )}
                  <Icon
                    name="ChevronDown"
                    className="size-3.5 text-muted-foreground"
                  />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className={SETTINGS_DROPDOWN_CONTENT_CLASS}
              >
                {IDLE_PROVIDER_SESSION_TIMEOUT_MINUTES.map((minutes) => (
                  <DropdownMenuItem
                    key={minutes}
                    onSelect={() =>
                      void onGeneralSettingsChange({
                        idleProviderSessionTimeoutMinutes: minutes,
                      })
                    }
                  >
                    {idleTimeoutLabel(minutes, ru)}
                    {minutes ===
                    defaultAppSettings.idleProviderSessionTimeoutMinutes
                      ? ru
                        ? " (по умолчанию)"
                        : " (default)"
                      : null}
                    <Icon
                      name="Check"
                      className={cn(
                        "ml-auto",
                        minutes !==
                          generalSettings.idleProviderSessionTimeoutMinutes &&
                          "opacity-0",
                        COARSE_POINTER_ICON_SIZE_CLASS,
                      )}
                    />
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </SettingsWithControl>
        </div>
        {providers.length === 0 ? null : (
          <div className="mt-4 space-y-3 border-t border-border pt-4">
            <div>
              <h3 className="text-sm font-medium text-foreground">
                {t("Collapse finished turns")}
              </h3>
              <p className="mt-0.5 text-xs leading-snug text-subtle-foreground/75">
                {t(
                  "When a turn finishes, fold its work into one Worked for row and keep the final answer visible. Turn off collapsing to keep every step of a finished turn visible.",
                )}
              </p>
            </div>
            <SettingsRowList>
              {directory.connections.map((provider) => (
                <CompletedTurnDisplayRow
                  key={provider.id}
                  disabled={disabled}
                  generalSettings={generalSettings}
                  onGeneralSettingsChange={onGeneralSettingsChange}
                  provider={provider}
                />
              ))}
              {directory.web.some((entry) => entry.provider) ? (
                <h4 className="pt-4 pb-2 text-xs font-medium text-muted-foreground">
                  WEB
                </h4>
              ) : null}
              {directory.web.flatMap(({ provider }) =>
                provider
                  ? [
                      <CompletedTurnDisplayRow
                        key={provider.id}
                        disabled={disabled}
                        generalSettings={generalSettings}
                        onGeneralSettingsChange={onGeneralSettingsChange}
                        provider={provider}
                      />,
                    ]
                  : [],
              )}
            </SettingsRowList>
          </div>
        )}
      </SettingsSection>
    </>
  );
}
