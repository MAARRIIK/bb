import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEventHandler,
} from "react";
import type {
  SystemExecutionOptionsModelLoadError,
  SystemProvidersQuery,
} from "@bb/server-contract";
import {
  resolveServiceTierOptions,
  type ProviderOptionDescriptor,
  type ReasoningLevel,
  type ServiceTier,
} from "@bb/domain";
import { useQueryClient } from "@tanstack/react-query";
import {
  stripModelBrandPrefix,
  type ProviderPickerOption,
} from "./model-brand-prefix";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { Input } from "@bb/shared-ui/input";
import {
  COARSE_POINTER_ICON_SIZE_CLASS,
  COARSE_POINTER_PROVIDER_TAB_SIZE_CLASS,
  COARSE_POINTER_TEXT_SM_CLASS,
} from "@bb/shared-ui/coarse-pointer-sizing";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@bb/shared-ui/popover";
import { Skeleton } from "@bb/shared-ui/skeleton";
import { LIST_HOVER_TRANSITION } from "@bb/shared-ui/motion";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  prefetchSystemExecutionOptions,
  useProviderPreviewExecutionOptions,
} from "@/hooks/queries/system-queries";
import { resolveModelCatalogSelection } from "@/hooks/thread-creation-options/model-catalog-selection";
import { formatModelLabel as formatFallbackModelLabel } from "@/hooks/thread-creation-options/selection-state";
import { reasoningLevelLabel } from "@/lib/reasoning-labels";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import {
  OPTION_BASE_CLASS_NAME,
  OPTION_INTERACTIVE_CLASS_NAME,
  OPTION_MUTED_CLASS_NAME,
  OPTION_TRIGGER_CONTENT_CLASS_NAME,
} from "@bb/shared-ui/option-display";
import { OptionPicker, type PickerOption } from "./OptionPicker";
import { workspaceProviderProfiles } from "./workspace-provider-profiles";
import type { ModelPickerOption } from "./model-picker-option";
import {
  MODEL_PICKER_MENU_WIDTH_CLASS_NAME,
  splitModelLabelTag,
} from "./model-picker-menu";
import { autoLabel } from "./CodexAutoMenu";
import { ModelReasoningMenu } from "./ModelReasoningMenuSplit";
import { searchPickerOptions } from "@bb/shared-ui/picker-search";
import { useResetPickerScroll } from "@bb/shared-ui/hooks/use-reset-picker-scroll";
import { formatModelLoadErrorText } from "./model-load-error-message";
import {
  useAppCommandContext,
  useAppCommandHandler,
  useAppCommandShortcut,
  useIndexedAppCommandHandlers,
} from "@/components/commands/AppCommandProvider";
import { AppCommandShortcutHint } from "@/components/commands/AppCommandShortcutHint";
import { isEditableKeyboardTarget } from "@/lib/app-keybindings";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import {
  APP_COMPOSER_SELECTOR,
  composerHoldsCaret,
  isActiveComposerShell,
} from "@/lib/active-composer";
import {
  ownsModelPickerCycleChord,
  resolveModelPickerToggle,
  type ModelPickerScope,
} from "./modelPickerToggle";
import {
  cycleReasoningValue,
  nextCycleValue,
  previousCycleValue,
} from "./modelPickerCycle";
import type {
  SessionOptionChoice,
  SessionOptionMenuSection,
} from "./SessionOptionsMenu";
import { isNonImeKey } from "@bb/shared-ui/lib/ime-keyboard";
import { useInterfaceTranslation } from "@/lib/interface-language";
import { useResolvedSidebarNavigation } from "@/components/sidebar/sidebarNavigationProvider";
import { useWorkspaceModelControl } from "./WorkspaceModelControl";
import { WorkspaceProviderTabs } from "./WorkspaceProviderTabs";
import "./workspace-model-picker.css";
import { useAtomValue } from "jotai";
import {
  arrangeModelMenu,
  modelMenuPreferenceAtom,
} from "@/lib/model-menu-preference";

const NO_AGENT_SECTIONS: readonly SessionOptionMenuSection[] = [];
function ignoreAgentOptionChange(): void {}

interface ResolvedProviderPreview {
  providerId: string;
  model: string;
  reasoningLevel: ReasoningLevel;
  supportsServiceTier: boolean;
  serviceTierOptions: readonly ProviderOptionDescriptor[];
}

export interface ModelReasoningPickerSelection {
  providerId: string;
  model: string;
  reasoningLevel: ReasoningLevel;
}

export interface ModelReasoningPickerHandoff {
  sourceProviderId: string;
  active: boolean;
  onStart: () => void;
  onExit: () => void;
  onSelect: (selection: ModelReasoningPickerSelection) => void;
}

export interface ModelReasoningPickerProviderSwitch {
  disabled: boolean;
  queueProviderId?: string;
  onSelect: (selection: ModelReasoningPickerSelection) => void;
}

const FAILED_TO_LOAD_MODELS_LABEL = "Failed to load models";
const EMPTY_MODEL_OPTIONS: readonly ModelPickerOption[] = [];
const EMPTY_SERVICE_TIER_OPTIONS: readonly ProviderOptionDescriptor[] = [];
const preserveModelLabel = (displayName: string): string => displayName;
const MODEL_CYCLE_COMMANDS = [
  "modelPicker.cycleModel",
  "modelPicker.cycleModelBackward",
] as const;
const PROVIDER_CYCLE_COMMANDS = [
  "modelPicker.cycleProvider",
  "modelPicker.cycleProviderBackward",
] as const;
const REASONING_CYCLE_COMMANDS = [
  "modelPicker.cycleReasoning",
  "modelPicker.cycleReasoningBackward",
] as const;

const MODEL_SEARCH_MIN_OPTIONS = 5;

const HANDOFF_DRAWER_TOP_CLASS_NAME =
  "[&>[data-persistent-drawer-handle]]:w-full [&>[data-persistent-drawer-handle]]:rounded-t-xl [&>[data-persistent-drawer-handle]]:bg-background";

export type MoreModelsOpenedBy = "hover" | "activation";

export type ModelNavRow =
  | { kind: "model"; option: ModelPickerOption }
  | { kind: "more-toggle" }
  | { kind: "more-submenu" };

export function buildModelNavRows({
  modelOptions,
  moreModelOptions,
  isCompactViewport,
  isSearching,
  showMoreModels,
}: {
  modelOptions: readonly ModelPickerOption[];
  moreModelOptions: readonly ModelPickerOption[];
  isCompactViewport: boolean;
  isSearching: boolean;
  showMoreModels: boolean;
}): ModelNavRow[] {
  const rows: ModelNavRow[] = modelOptions.map((option): ModelNavRow => ({
    kind: "model",
    option,
  }));
  if (moreModelOptions.length === 0) return rows;

  if (isSearching) {
    for (const option of moreModelOptions) rows.push({ kind: "model", option });
    return rows;
  }

  if (!isCompactViewport) {
    rows.push({ kind: "more-submenu" });
    return rows;
  }

  rows.push({ kind: "more-toggle" });
  if (showMoreModels) {
    for (const option of moreModelOptions) {
      rows.push({ kind: "model", option });
    }
  }
  return rows;
}

interface ModelReasoningPickerProps {
  autoControl?: import("./codex-auto-control").CodexAutoControl;
  providerRouting?: SystemProvidersQuery;
  providerOptions: readonly ProviderPickerOption[];
  selectedProviderId: string;
  onSelectedProviderChange?: (value: string) => void;
  onProviderPreviewResolved?: (value: ResolvedProviderPreview) => void;
  requireVerifiedProviderPreview?: boolean;
  hasMultipleProviders: boolean;
  modelValue: string;
  modelOptions: readonly ModelPickerOption[];
  moreModelOptions?: readonly ModelPickerOption[];
  modelIsLoading?: boolean;
  modelLoadFailed?: boolean;
  modelLoadError?: SystemExecutionOptionsModelLoadError | null;
  onModelChange: (value: string) => void;
  formatModelLabel?: (displayName: string) => string;
  reasoningValue: ReasoningLevel;
  reasoningOptions: readonly PickerOption<ReasoningLevel>[];
  reasoningIsLoading: boolean;
  onReasoningChange: (value: ReasoningLevel) => void;
  serviceTierValue: ServiceTier | undefined;
  serviceTierOptions: readonly ProviderOptionDescriptor[];
  onServiceTierChange: (value: ServiceTier) => void;
  agentSections?: readonly SessionOptionMenuSection[];
  onAgentOptionChange?: (optionId: string, value: SessionOptionChoice) => void;
  commandShortcutsEnabled?: boolean;
  serviceTierSupportByProvider?: Record<string, boolean>;
  className?: string;
  muted?: boolean;
  modal?: boolean;
  align?: "start" | "center" | "end";
  disabled?: boolean;
  handoff?: ModelReasoningPickerHandoff;
  providerSwitch?: ModelReasoningPickerProviderSwitch;
}

export function ModelReasoningPicker(props: ModelReasoningPickerProps) {
  const menuPreferences = useAtomValue(modelMenuPreferenceAtom);
  return (
    <ModelReasoningPickerInner {...props} menuPreferences={menuPreferences} />
  );
}

function ModelReasoningPickerInner({
  autoControl,
  menuPreferences,
  providerOptions,
  providerRouting,
  selectedProviderId,
  onSelectedProviderChange,
  onProviderPreviewResolved,
  requireVerifiedProviderPreview = false,
  hasMultipleProviders,
  modelValue,
  modelOptions: allModelOptions,
  moreModelOptions: allMoreModelOptions = [],
  modelIsLoading = false,
  modelLoadFailed = false,
  modelLoadError,
  onModelChange,
  formatModelLabel,
  reasoningValue,
  reasoningOptions,
  reasoningIsLoading,
  onReasoningChange,
  serviceTierValue,
  serviceTierOptions,
  onServiceTierChange,
  agentSections = NO_AGENT_SECTIONS,
  onAgentOptionChange = ignoreAgentOptionChange,
  commandShortcutsEnabled = true,
  serviceTierSupportByProvider,
  className,
  muted,
  modal = false,
  align = "start",
  disabled,
  handoff,
  providerSwitch,
}: ModelReasoningPickerProps & {
  menuPreferences: Parameters<typeof arrangeModelMenu>[1];
}) {
  const modelOptions = useMemo(
    () =>
      arrangeModelMenu(
        allModelOptions,
        menuPreferences,
        selectedProviderId,
        modelValue,
      ),
    [allModelOptions, menuPreferences, selectedProviderId, modelValue],
  );
  const moreModelOptions = useMemo(
    () =>
      arrangeModelMenu(
        allMoreModelOptions,
        menuPreferences,
        selectedProviderId,
        modelValue,
      ),
    [allMoreModelOptions, menuPreferences, selectedProviderId, modelValue],
  );
  const { t, language } = useInterfaceTranslation();
  const accountControl = useWorkspaceModelControl();
  const navigation = useResolvedSidebarNavigation();
  const workspace =
    accountControl !== null ||
    (navigation.kind === "plugin" &&
      navigation.slot.pluginId === "tailgrids-ide");
  const workspaceRu = workspace && language === "ru";
  const isCompactViewport = useIsCompactViewport();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const registeredToggleShortcut = useAppCommandShortcut("modelPicker.toggle");
  const toggleShortcut = commandShortcutsEnabled
    ? registeredToggleShortcut
    : null;
  const [searchQuery, setSearchQuery] = useState("");
  const listRef = useResetPickerScroll<HTMLDivElement>(searchQuery);
  const [activeIndex, setActiveIndex] = useState(-1);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const isSearching = searchQuery.trim().length > 0;
  const navId = useId();
  const listboxId = `${navId}-listbox`;
  const optionDomId = (index: number) => `${navId}-opt-${index}`;

  const [previewProviderId, setPreviewProviderId] = useState<string | null>(
    null,
  );
  const [showMoreModels, setShowMoreModels] = useState(false);
  const [moreModelsOpenedBy, setMoreModelsOpenedBy] =
    useState<MoreModelsOpenedBy | null>(null);
  const [trackedSelectedProviderId, setTrackedSelectedProviderId] =
    useState(selectedProviderId);
  const [browsingHandoff, setHandoffMode] = useState(false);
  const handoffMode =
    handoff !== undefined && (handoff.active || browsingHandoff);
  const [browsedReasoningLevel, setBrowsedReasoningLevel] =
    useState<ReasoningLevel | null>(null);

  if (trackedSelectedProviderId !== selectedProviderId) {
    setTrackedSelectedProviderId(selectedProviderId);
    setHandoffMode(
      open &&
        handoff !== undefined &&
        selectedProviderId !== handoff.sourceProviderId,
    );
    setBrowsedReasoningLevel(null);
    setPreviewProviderId(null);
    setShowMoreModels(false);
    setMoreModelsOpenedBy(null);
    setSearchQuery("");
    setActiveIndex(-1);
  }

  const activeProviderId = previewProviderId ?? selectedProviderId;

  const selectedProvider = providerOptions.find(
    (p) => p.value === selectedProviderId,
  );
  const ProviderIcon = selectedProvider?.icon;
  const selectedModelOption = modelOptions.find((m) => m.value === modelValue);
  const selectedModelLabel =
    selectedModelOption?.label ??
    (modelIsLoading
      ? (formatModelLabel ?? formatFallbackModelLabel)(modelValue)
      : modelValue);
  const hasSelectedModel = selectedModelLabel.trim().length > 0;
  const showLoadingTrigger = modelIsLoading && !hasSelectedModel;
  const selectedProviderLabel = selectedProvider?.label ?? selectedProviderId;
  const selectedModelLoadErrorMatches =
    modelLoadError?.providerId === selectedProviderId;
  const selectedModelLoadFailed =
    modelLoadFailed || selectedModelLoadErrorMatches;
  const canSwitchProviders =
    hasMultipleProviders &&
    onSelectedProviderChange !== undefined &&
    providerOptions.length > 1;
  const queryClient = useQueryClient();
  const prefetchProviderTab = (providerId: string) => {
    if (providerId === selectedProviderId) {
      return;
    }
    prefetchSystemExecutionOptions(queryClient, {
      routing: providerRouting ?? {},
      providerId,
    });
  };
  const hasAlternateSelectionPath =
    modelOptions.length > 0 ||
    (selectedModelLoadErrorMatches && canSwitchProviders);
  const selectedModelLoadErrorText =
    selectedModelLoadErrorMatches && modelLoadError
      ? formatModelLoadErrorText({
          error: modelLoadError,
          providerLabel: selectedProviderLabel,
        })
      : "Could not load models.";
  const triggerModelLabel = showLoadingTrigger
    ? "Loading models..."
    : hasSelectedModel
      ? stripModelBrandPrefix(selectedModelLabel, selectedProvider?.brandPrefix)
      : selectedModelLoadFailed
        ? hasAlternateSelectionPath
          ? "Select model"
          : FAILED_TO_LOAD_MODELS_LABEL
        : modelOptions.length === 0
          ? canSwitchProviders
            ? "Select model"
            : "No models available"
          : "Select model";
  const triggerModelValueIsDestructive =
    triggerModelLabel === FAILED_TO_LOAD_MODELS_LABEL;
  const { base: triggerModelBase, tag: triggerModelTag } =
    splitModelLabelTag(triggerModelLabel);

  const selectedReasoningOption = reasoningOptions.find(
    (r) => r.value === reasoningValue,
  );
  const triggerReasoningLabel = hasSelectedModel
    ? (selectedReasoningOption?.label ??
      (modelIsLoading ? reasoningLevelLabel(reasoningValue, undefined) : null))
    : null;

  const isPreviewing =
    previewProviderId !== null && previewProviderId !== selectedProviderId;
  const isProviderSwitchPreview =
    providerSwitch !== undefined && isPreviewing && !handoffMode;
  const previewQuery = useProviderPreviewExecutionOptions({
    enabled: isPreviewing,
    ...providerRouting,
    providerId: isPreviewing ? previewProviderId : undefined,
  });
  const previewProviders = previewQuery.data?.providers;
  const previewProvider = useMemo(
    () =>
      isPreviewing
        ? previewProviders?.find(
            (provider) => provider.id === previewProviderId,
          )
        : undefined,
    [isPreviewing, previewProviderId, previewProviders],
  );
  const previewCatalogIsVerified =
    isPreviewing &&
    previewProvider !== undefined &&
    previewQuery.data !== undefined &&
    !previewQuery.isPlaceholderData &&
    !previewQuery.isError &&
    previewQuery.data.modelLoadError === null;
  const queuePreview =
    isProviderSwitchPreview &&
    providerSwitch.queueProviderId === previewProviderId;
  const previewSelectionBlocked =
    isPreviewing &&
    (previewProvider === undefined ||
      ((requireVerifiedProviderPreview || isProviderSwitchPreview) &&
        !previewCatalogIsVerified) ||
      (isProviderSwitchPreview && providerSwitch.disabled && !queuePreview));

  const previewSelection = useMemo(
    () =>
      isPreviewing
        ? resolveModelCatalogSelection({
            models: previewProvider ? (previewQuery.data?.models ?? []) : [],
            selectedOnlyModels: previewProvider
              ? (previewQuery.data?.selectedOnlyModels ?? [])
              : [],
            selectedModel: "",
            preferredReasoningLevel: reasoningValue,
            provider: previewProvider,
            catalogIsVerified: previewCatalogIsVerified,
            formatModelLabel: formatModelLabel ?? preserveModelLabel,
          })
        : null,
    [
      formatModelLabel,
      isPreviewing,
      previewCatalogIsVerified,
      previewProvider,
      previewQuery.data?.models,
      previewQuery.data?.selectedOnlyModels,
      reasoningValue,
    ],
  );
  const previewModelOptions = useMemo(
    () =>
      arrangeModelMenu(
        previewSelection?.modelOptions ?? modelOptions,
        menuPreferences,
        activeProviderId,
        activeProviderId === selectedProviderId ? modelValue : "",
      ),
    [
      previewSelection,
      modelOptions,
      menuPreferences,
      activeProviderId,
      selectedProviderId,
      modelValue,
    ],
  );
  const previewMoreModelOptions = useMemo(
    () =>
      arrangeModelMenu(
        previewSelection?.moreModelOptions ?? moreModelOptions,
        menuPreferences,
        activeProviderId,
        activeProviderId === selectedProviderId ? modelValue : "",
      ),
    [
      previewSelection,
      moreModelOptions,
      menuPreferences,
      activeProviderId,
      selectedProviderId,
      modelValue,
    ],
  );
  const activeReasoningOptions = isPreviewing
    ? (previewSelection?.reasoningOptions ?? [])
    : reasoningOptions;
  const activeReasoningValue: ReasoningLevel | "" =
    handoffMode || isProviderSwitchPreview
      ? (browsedReasoningLevel ??
        (isPreviewing ? previewSelection?.reasoningLevel : reasoningValue) ??
        "")
      : isPreviewing
        ? ""
        : reasoningValue;
  const activeModelLoadError = isPreviewing
    ? (previewQuery.data?.modelLoadError ?? null)
    : (modelLoadError ?? null);
  const activeModelIsLoading = isPreviewing
    ? previewQuery.isLoading
    : modelIsLoading;
  const activeProvider = providerOptions.find(
    (p) => p.value === activeProviderId,
  );
  const activeProviderLabel = activeProvider?.label ?? activeProviderId;
  const activeModelLoadErrorMatches =
    activeModelLoadError?.providerId === activeProviderId;
  const activeModelLoadFailed = isPreviewing
    ? previewQuery.isError || activeModelLoadErrorMatches
    : modelLoadFailed || activeModelLoadErrorMatches;
  const activeModelOptions = previewModelOptions;
  const activeMoreModelOptions = previewSelectionBlocked
    ? EMPTY_MODEL_OPTIONS
    : previewMoreModelOptions;
  const hasActiveModelOptions = activeModelOptions.length > 0;
  const activeModelErrorIsProviderSpecific =
    activeModelLoadErrorMatches && activeModelLoadError !== null;
  const isShowingModelError =
    !activeModelIsLoading && !hasActiveModelOptions && activeModelLoadFailed;
  const showProviderTabs =
    (handoffMode || canSwitchProviders) &&
    providerOptions.length > 1 &&
    (!isShowingModelError || activeModelErrorIsProviderSpecific);

  const { tabs: providerTabs, accounts: workspaceProfiles } = workspace
    ? workspaceProviderProfiles(
        providerOptions,
        activeProviderId,
        workspaceRu,
        selectedProviderId,
      )
    : { tabs: providerOptions, accounts: [] };
  const claudeProfile =
    workspace &&
    !isPreviewing &&
    activeProviderId === "claude-code" &&
    !accountControl?.hasAccountControl
      ? agentSections.find((section) => section.id === "claudeLocalProfile")
      : undefined;
  const activeBrandPrefix = activeProvider?.brandPrefix;
  const filteredModelOptions = useMemo(() => {
    if (!isSearching) {
      return activeModelOptions;
    }
    return searchPickerOptions({
      options: [...activeModelOptions, ...activeMoreModelOptions],
      query: searchQuery,
      getLabel: (option) =>
        stripModelBrandPrefix(option.label, activeBrandPrefix),
      getAliases: (option) =>
        option.routeProviderId
          ? [option.routeProviderId, option.value]
          : [option.value],
    });
  }, [
    activeBrandPrefix,
    activeModelOptions,
    activeMoreModelOptions,
    isSearching,
    searchQuery,
  ]);
  const filteredMoreModelOptions = isSearching
    ? EMPTY_MODEL_OPTIONS
    : activeMoreModelOptions;

  const navRows = useMemo(
    () =>
      buildModelNavRows({
        modelOptions: filteredModelOptions,
        moreModelOptions: filteredMoreModelOptions,
        isCompactViewport,
        isSearching,
        showMoreModels,
      }),
    [
      filteredModelOptions,
      filteredMoreModelOptions,
      isCompactViewport,
      isSearching,
      showMoreModels,
    ],
  );

  const highlightedIndex =
    activeIndex >= 0 && activeIndex < navRows.length ? activeIndex : -1;

  const previewActiveModel = previewSelection?.activeModel;
  const previewServiceTierOptions = useMemo(
    () =>
      previewProviderId !== null &&
      (serviceTierSupportByProvider?.[previewProviderId] ?? false)
        ? resolveServiceTierOptions({
            provider: previewProvider,
            model: previewActiveModel,
          })
        : EMPTY_SERVICE_TIER_OPTIONS,
    [
      previewActiveModel,
      previewProvider,
      previewProviderId,
      serviceTierSupportByProvider,
    ],
  );
  useEffect(() => {
    if (
      !previewCatalogIsVerified ||
      !previewProviderId ||
      !previewSelection?.selectedModel
    ) {
      return;
    }
    const provider = previewQuery.data?.providers.find(
      (candidate) => candidate.id === previewProviderId,
    );
    onProviderPreviewResolved?.({
      providerId: previewProviderId,
      model: previewSelection.selectedModel,
      reasoningLevel: previewSelection.reasoningLevel,
      supportsServiceTier: provider?.capabilities.supportsServiceTier ?? false,
      serviceTierOptions: previewServiceTierOptions,
    });
  }, [
    onProviderPreviewResolved,
    previewCatalogIsVerified,
    previewProviderId,
    previewQuery.data?.providers,
    previewSelection,
    previewServiceTierOptions,
  ]);
  const activeServiceTierOptions =
    handoffMode || isProviderSwitchPreview || !hasActiveModelOptions
      ? EMPTY_SERVICE_TIER_OPTIONS
      : isPreviewing
        ? previewServiceTierOptions
        : serviceTierOptions;
  const selectedServiceTierOption =
    hasSelectedModel && modelOptions.length > 0
      ? serviceTierOptions.find((option) => option.id === serviceTierValue)
      : undefined;
  const showReasoningSection =
    !isShowingModelError &&
    activeReasoningOptions.length > 0 &&
    (isPreviewing
      ? hasActiveModelOptions && !activeModelIsLoading
      : hasSelectedModel && !modelIsLoading && !selectedModelLoadFailed);
  const showReasoningPlaceholder =
    reasoningIsLoading &&
    !isPreviewing &&
    !isShowingModelError &&
    hasSelectedModel &&
    !modelIsLoading &&
    !selectedModelLoadFailed;

  const resetBrowseState = useCallback(() => {
    setHandoffMode(false);
    setBrowsedReasoningLevel(null);
    setPreviewProviderId(null);
    setShowMoreModels(false);
    setMoreModelsOpenedBy(null);
    setSearchQuery("");
    setActiveIndex(-1);
  }, []);
  const handleMobileContentAnimationEnd = useCallback(
    (isOpen: boolean) => {
      if (!isOpen) {
        resetBrowseState();
      }
    },
    [resetBrowseState],
  );

  const toggleShowMoreModels = useCallback(() => {
    setShowMoreModels((current) => !current);
  }, []);

  const handleModelSelect = useCallback(
    (model: string) => {
      if (previewSelectionBlocked) return;
      if (handoff !== undefined && handoffMode) {
        handoff.onSelect({
          providerId: activeProviderId,
          model,
          reasoningLevel:
            browsedReasoningLevel ??
            (isPreviewing ? previewSelection?.reasoningLevel : undefined) ??
            reasoningValue,
        });
        setMoreModelsOpenedBy(null);
        return;
      }
      if (isProviderSwitchPreview) {
        setOpen(false);
        providerSwitch.onSelect({
          providerId: activeProviderId,
          model,
          reasoningLevel:
            browsedReasoningLevel ??
            previewSelection?.reasoningLevel ??
            reasoningValue,
        });
        return;
      }
      autoControl?.choose();
      onModelChange(model);
      setMoreModelsOpenedBy(null);
      setPreviewProviderId(null);
    },
    [
      activeProviderId,
      handoff,
      handoffMode,
      browsedReasoningLevel,
      isProviderSwitchPreview,
      providerSwitch,
      isPreviewing,
      autoControl,
      onModelChange,
      previewSelection,
      previewSelectionBlocked,
      reasoningValue,
    ],
  );

  const handleHandoffProviderSelect = useCallback(
    (providerId: string) => {
      setHandoffMode(true);
      setPreviewProviderId(
        providerId === selectedProviderId ? null : providerId,
      );
      setBrowsedReasoningLevel(null);
      setShowMoreModels(false);
      setMoreModelsOpenedBy(null);
      setSearchQuery("");
      setActiveIndex(-1);
    },
    [selectedProviderId],
  );
  const handleProviderSelect = useCallback(
    (providerId: string) => {
      if (providerSwitch !== undefined && !handoffMode) {
        setPreviewProviderId(
          providerId === selectedProviderId ? null : providerId,
        );
        setBrowsedReasoningLevel(null);
        setShowMoreModels(false);
        setMoreModelsOpenedBy(null);
        setSearchQuery("");
        setActiveIndex(-1);
        setOpen(true);
        return;
      }
      if (
        open &&
        handoff !== undefined &&
        (handoffMode || providerId !== handoff.sourceProviderId)
      ) {
        handleHandoffProviderSelect(providerId);
        return;
      }
      onSelectedProviderChange?.(providerId);
      const nextPreviewProviderId =
        open && providerId !== selectedProviderId ? providerId : null;
      setPreviewProviderId(nextPreviewProviderId);
      setSearchQuery("");
      setActiveIndex(-1);
    },
    [
      handoff,
      providerSwitch,
      handoffMode,
      handleHandoffProviderSelect,
      onSelectedProviderChange,
      open,
      selectedProviderId,
    ],
  );
  const startHandoffMode = useCallback(() => {
    handoff?.onStart();
    handleHandoffProviderSelect(selectedProviderId);
  }, [handoff, handleHandoffProviderSelect, selectedProviderId]);
  const exitHandoffMode = useCallback(() => {
    setHandoffMode(false);
    setBrowsedReasoningLevel(null);
    setPreviewProviderId(null);
    setSearchQuery("");
    handoff?.onExit();
  }, [handoff]);

  const handleReasoningSelect = useCallback(
    (level: ReasoningLevel) => {
      if (previewSelectionBlocked) return;
      if (handoffMode || isProviderSwitchPreview) {
        setBrowsedReasoningLevel(level);
        if (!isPreviewing) {
          onReasoningChange(level);
        }
        return;
      }
      if (isPreviewing && previewSelection?.selectedModel) {
        onModelChange(previewSelection.selectedModel);
      }
      onReasoningChange(level);
      setPreviewProviderId(null);
      setMoreModelsOpenedBy(null);
    },
    [
      handoffMode,
      isProviderSwitchPreview,
      isPreviewing,
      previewSelection,
      onModelChange,
      onReasoningChange,
      previewSelectionBlocked,
    ],
  );

  const paneContext = useOptionalPaneContext();
  const isFocusedPane = paneContext?.isFocused ?? true;
  const isSplitPane = paneContext?.isSplitPane ?? false;
  const resolveCommandScope = useCallback(
    (target: EventTarget | null): ModelPickerScope => {
      const composer =
        triggerRef.current?.closest(APP_COMPOSER_SELECTOR) ?? null;
      return {
        disabled: disabled ?? false,
        isFocusedPane,
        isSplitPane,
        isActiveComposer: isActiveComposerShell(composer, target),
        caretInThisComposer: composerHoldsCaret(composer, target),
        editableOutsideComposer:
          isEditableKeyboardTarget(target) &&
          !(
            target instanceof Element &&
            target.closest(APP_COMPOSER_SELECTOR) !== null
          ),
      };
    },
    [disabled, isFocusedPane, isSplitPane],
  );
  useAppCommandContext(
    "modelPickerOpen",
    commandShortcutsEnabled && open && !disabled,
  );
  const ownsCycleChord = (target: EventTarget | null): boolean =>
    commandShortcutsEnabled &&
    ownsModelPickerCycleChord({ open, ...resolveCommandScope(target) });
  useAppCommandHandler(
    "modelPicker.toggle",
    ({ target }) => {
      if (!commandShortcutsEnabled) return false;
      const action = resolveModelPickerToggle({
        open,
        ...resolveCommandScope(target),
      });
      if (action === "ignore") return false;
      setOpen(action === "open");
      return true;
    },
    50,
    commandShortcutsEnabled,
  );
  useIndexedAppCommandHandlers(
    MODEL_CYCLE_COMMANDS,
    (index, { target }) => {
      if (!ownsCycleChord(target)) return false;
      const options = (
        handoffMode || isProviderSwitchPreview
          ? activeModelOptions
          : modelOptions
      ).filter((option) => option.disabled !== true);
      const value =
        (handoffMode || isProviderSwitchPreview) && isPreviewing
          ? (previewSelection?.selectedModel ?? "")
          : modelValue;
      const next =
        index === 0
          ? nextCycleValue(options, value)
          : previousCycleValue(options, value);
      if (next !== null) {
        if (handoffMode || isProviderSwitchPreview) {
          handleModelSelect(next);
        } else {
          onModelChange(next);
          setPreviewProviderId(null);
        }
      }
      return true;
    },
    50,
    commandShortcutsEnabled,
  );
  useIndexedAppCommandHandlers(
    PROVIDER_CYCLE_COMMANDS,
    (index, { target }) => {
      if (!ownsCycleChord(target)) return false;
      if (handoffMode) {
        const next =
          index === 0
            ? nextCycleValue(providerTabs, activeProviderId)
            : previousCycleValue(providerTabs, activeProviderId);
        if (next !== null) {
          handleHandoffProviderSelect(next);
        }
        return true;
      }
      if (canSwitchProviders && onSelectedProviderChange !== undefined) {
        const next =
          index === 0
            ? nextCycleValue(providerTabs, activeProviderId)
            : previousCycleValue(providerTabs, activeProviderId);
        if (next !== null) {
          handleProviderSelect(next);
        }
      }
      return true;
    },
    50,
    commandShortcutsEnabled,
  );
  useIndexedAppCommandHandlers(
    REASONING_CYCLE_COMMANDS,
    (index, { target }) => {
      if (!ownsCycleChord(target)) return false;
      const value =
        handoffMode || isProviderSwitchPreview
          ? activeReasoningValue
          : reasoningValue;
      if (value === "") return true;
      const next = cycleReasoningValue(
        handoffMode || isProviderSwitchPreview
          ? activeReasoningOptions
          : reasoningOptions,
        value,
        index === 0 ? "forward" : "backward",
      );
      if (next !== null) {
        if (handoffMode || isProviderSwitchPreview) {
          handleReasoningSelect(next);
        } else {
          onReasoningChange(next);
          setPreviewProviderId(null);
        }
      }
      return true;
    },
    50,
    commandShortcutsEnabled,
  );
  const handleReasoningArrowKeyDown: KeyboardEventHandler<HTMLElement> = (
    event,
  ) => {
    if (
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      disabled ||
      !showReasoningSection ||
      previewSelectionBlocked ||
      (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
    ) {
      return;
    }
    if (
      isEditableKeyboardTarget(event.target) &&
      (event.target !== searchInputRef.current || searchQuery.length > 0)
    ) {
      return;
    }
    const index = activeReasoningOptions.findIndex(
      (option) => option.value === activeReasoningValue,
    );
    if (index < 0) return;
    event.preventDefault();
    event.stopPropagation();
    const next =
      activeReasoningOptions[index + (event.key === "ArrowRight" ? 1 : -1)];
    if (next) handleReasoningSelect(next.value);
  };

  const handleQueryChange = useCallback((value: string) => {
    setSearchQuery(value);
    setActiveIndex(-1);
  }, []);

  const handleSearchKeyDown = useCallback<
    KeyboardEventHandler<HTMLInputElement>
  >(
    (event) => {
      if (
        autoControl &&
        !isPreviewing &&
        activeProviderId === "codex" &&
        /^(auto|авто)$/i.test(searchQuery.trim()) &&
        isNonImeKey(event, "Enter")
      ) {
        event.preventDefault();
        autoControl.choose(autoControl.strategy ?? "balanced");
        setSearchQuery("");
        return;
      }
      const total = navRows.length;

      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (total === 0) return;
        setActiveIndex((current) => {
          const from = current >= total ? -1 : current;
          return from >= total - 1 ? 0 : from + 1;
        });
        return;
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (total === 0) return;
        setActiveIndex((current) => {
          const from = current >= total ? -1 : current;
          return from <= 0 ? total - 1 : from - 1;
        });
        return;
      }

      const row = highlightedIndex >= 0 ? navRows[highlightedIndex] : undefined;
      if (!row) return;

      if (
        row.kind === "more-submenu" &&
        event.key === "ArrowRight" &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        setMoreModelsOpenedBy("activation");
        return;
      }

      if (isNonImeKey(event, "Enter")) {
        event.preventDefault();
        if (row.kind === "model") {
          if (row.option.disabled === true) return;
          handleModelSelect(row.option.value);
        } else if (row.kind === "more-toggle") {
          toggleShowMoreModels();
        } else {
          setMoreModelsOpenedBy("activation");
        }
      }
    },
    [
      autoControl,
      isPreviewing,
      activeProviderId,
      searchQuery,
      navRows,
      highlightedIndex,
      handleModelSelect,
      toggleShowMoreModels,
    ],
  );

  useEffect(() => {
    if (highlightedIndex < 0) return;
    const el = document.getElementById(`${navId}-opt-${highlightedIndex}`);
    el?.scrollIntoView({ block: "nearest" });
  }, [highlightedIndex, navId]);

  const TriggerIcon =
    hasSelectedModel || modelIsLoading ? ProviderIcon : undefined;
  const triggerTitleModelLabel = showLoadingTrigger
    ? "Loading models..."
    : selectedModelLoadFailed
      ? selectedModelLoadErrorText
      : triggerModelLabel;
  const autoText = autoControl?.strategy
    ? "Auto · " + autoLabel(autoControl.strategy, workspaceRu)
    : null;
  const triggerTitle =
    autoText ??
    [
      `${selectedProviderLabel}: ${triggerTitleModelLabel}`,
      triggerReasoningLabel ? ` · ${triggerReasoningLabel} reasoning` : "",
      selectedServiceTierOption
        ? ` (${selectedServiceTierOption.label} mode)`
        : "",
    ].join("");
  const trigger = (
    <Button
      ref={triggerRef}
      type="button"
      variant="ghost"
      size="sm"
      aria-label={
        toggleShortcut
          ? `Provider, model and reasoning (${toggleShortcut.label})`
          : "Provider, model and reasoning"
      }
      aria-keyshortcuts={toggleShortcut?.ariaKeyshortcuts}
      disabled={disabled}
      {...ModelReasoningMenu.intentProps}
      onKeyDown={handleReasoningArrowKeyDown}
      onClick={(event) => {
        if (workspace && isCompactViewport)
          event.currentTarget.focus({ preventScroll: true });
      }}
      className={cn(
        OPTION_BASE_CLASS_NAME,
        OPTION_INTERACTIVE_CLASS_NAME,
        LIST_HOVER_TRANSITION,
        muted && OPTION_MUTED_CLASS_NAME,
        muted && "font-normal",
        disabled && "cursor-default disabled:opacity-100",
        className,
      )}
    >
      <span className={OPTION_TRIGGER_CONTENT_CLASS_NAME} title={triggerTitle}>
        {showLoadingTrigger ? (
          <>
            {TriggerIcon ? (
              <TriggerIcon className="size-4 shrink-0" />
            ) : (
              <Icon
                name="Spinner"
                className="size-3.5 shrink-0 animate-spin text-muted-foreground"
                aria-hidden
              />
            )}
            <span className="sr-only">Loading models</span>
            <Skeleton
              aria-hidden
              data-model-loading-placeholder="trigger-model"
              className="h-3 w-10 shrink-0 rounded-sm"
            />
            <Skeleton
              aria-hidden
              data-model-loading-placeholder="trigger-reasoning"
              className="h-3 w-8 shrink-0 rounded-sm"
            />
          </>
        ) : !autoText && selectedServiceTierOption ? (
          <Icon
            name={selectedServiceTierOption.icon ?? "Zap"}
            className="size-3.5 shrink-0 fill-current text-subtle-foreground"
          />
        ) : TriggerIcon ? (
          <TriggerIcon className="size-4 shrink-0" />
        ) : null}
        {showLoadingTrigger ? null : (
          <>
            <span
              className={cn(
                "min-w-0 truncate",
                triggerModelValueIsDestructive && "text-destructive-text",
              )}
            >
              {autoText ?? triggerModelBase}
            </span>
            {!autoText && triggerModelTag ? (
              <span className="shrink-0 text-subtle-foreground">
                {triggerModelTag}
              </span>
            ) : null}
            {!autoText && triggerReasoningLabel ? (
              <span
                className="shrink-0 text-subtle-foreground"
                data-promptbox-hide-compact=""
              >
                {triggerReasoningLabel}
              </span>
            ) : reasoningIsLoading && hasSelectedModel && !modelIsLoading ? (
              <Skeleton
                aria-hidden
                data-reasoning-loading-placeholder="trigger"
                data-promptbox-hide-compact=""
                className="h-3 w-8 shrink-0 rounded-sm"
              />
            ) : null}
          </>
        )}
      </span>
      {disabled ? null : (
        <Icon
          name="ChevronDown"
          className={cn(
            "size-3.5 shrink-0",
            muted ? "text-subtle-foreground/75" : "text-muted-foreground",
          )}
        />
      )}
      <AppCommandShortcutHint
        shortcut={disabled ? null : toggleShortcut}
        className="ml-1"
      />
    </Button>
  );

  if (disabled) {
    return trigger;
  }

  const showSearchInput =
    workspace ||
    isCompactViewport ||
    (hasActiveModelOptions &&
      !activeModelIsLoading &&
      !isShowingModelError &&
      activeModelOptions.length + activeMoreModelOptions.length >
        MODEL_SEARCH_MIN_OPTIONS);

  return (
    <Popover open={open} onOpenChange={setOpen} modal={modal}>
      {workspace && accountControl ? (
        <PopoverAnchor virtualRef={accountControl.anchorRef} />
      ) : null}
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        data-workspace-model-picker={workspace || undefined}
        align={workspace ? "end" : align}
        side={workspace ? "top" : undefined}
        sideOffset={workspace ? 9 : 4}
        collisionPadding={workspace ? 12 : undefined}
        onInteractOutside={(event) => {
          if (
            !workspace ||
            !accountControl ||
            !(event.target instanceof Element)
          )
            return;
          const owner = event.target
            .closest("[data-workspace-account-menu-owner]")
            ?.getAttribute("data-workspace-account-menu-owner");
          if (owner === accountControl.ownerId) event.preventDefault();
        }}
        mobileTitle={
          handoffMode
            ? workspaceRu
              ? "Продолжить в новом диалоге"
              : "Handoff to new thread"
            : workspaceRu
              ? "Модели"
              : "Model"
        }
        mobileClassName={cn(
          "h-[min(32rem,80dvh)]",
          handoffMode && HANDOFF_DRAWER_TOP_CLASS_NAME,
          workspace && "workspace-model-picker-sheet",
        )}
        onKeyDown={handleReasoningArrowKeyDown}
        onMobileContentAnimationEnd={handleMobileContentAnimationEnd}
        autoFocusRef={showSearchInput ? searchInputRef : undefined}
        className={cn(
          "flex min-h-0 flex-col p-0",
          MODEL_PICKER_MENU_WIDTH_CLASS_NAME,
          isCompactViewport
            ? "flex-1 overflow-y-hidden"
            : "max-h-[min(var(--radix-popover-content-available-height),calc(100dvh-0.5rem))] overflow-hidden",
        )}
      >
        <ResetBrowseStateOnContentUnmount onReset={resetBrowseState} />
        {handoffMode ? <HandoffModeHeader onBack={exitHandoffMode} /> : null}
        {workspace && providerOptions.length > 0 ? (
          <WorkspaceProviderTabs
            selectionDisabled={!showProviderTabs && providerOptions.length > 1}
            providers={providerTabs}
            activeProviderId={activeProviderId}
            onSelect={handleProviderSelect}
            onPrefetch={prefetchProviderTab}
            ru={workspaceRu}
          />
        ) : showProviderTabs ? (
          <div className="flex shrink-0 items-center gap-0.5 border-b border-border bg-background px-2.5 pt-1">
            {providerOptions.map((provider) => {
              const TabIcon = provider.icon;
              const isActive = provider.value === activeProviderId;
              const isHandoffSource =
                handoffMode &&
                handoff !== undefined &&
                provider.value === handoff.sourceProviderId;
              return (
                <button
                  key={provider.value}
                  type="button"
                  title={
                    isHandoffSource
                      ? `${provider.label} (current thread)`
                      : provider.label
                  }
                  onMouseDown={(event) => event.preventDefault()}
                  onPointerEnter={() => prefetchProviderTab(provider.value)}
                  onFocus={() => prefetchProviderTab(provider.value)}
                  onClick={() => {
                    if (provider.value === activeProviderId) {
                      return;
                    }
                    handleProviderSelect(provider.value);
                  }}
                  className={cn(
                    "flex items-center justify-center border-b-2 focus-visible:outline-none",
                    LIST_HOVER_TRANSITION,
                    COARSE_POINTER_PROVIDER_TAB_SIZE_CLASS,
                    isActive
                      ? "border-foreground text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {TabIcon ? (
                    <TabIcon className={COARSE_POINTER_ICON_SIZE_CLASS} />
                  ) : (
                    <span
                      className={cn(
                        "font-medium",
                        COARSE_POINTER_TEXT_SM_CLASS,
                      )}
                    >
                      {provider.label.charAt(0)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ) : null}

        {showSearchInput ? (
          <ModelSearchInput
            workspaceRu={workspaceRu}
            inputRef={searchInputRef}
            query={searchQuery}
            onQueryChange={handleQueryChange}
            onKeyDown={handleSearchKeyDown}
            listboxId={listboxId}
            activeOptionId={
              highlightedIndex >= 0 ? optionDomId(highlightedIndex) : undefined
            }
          />
        ) : null}

        {isProviderSwitchPreview ? (
          <p className="px-3 py-2 text-sm text-muted-foreground" role="status">
            {queuePreview
              ? language === "ru"
                ? "Выберите модель для следующего сообщения. После текущего ответа ChatGPT получит последние сообщения диалога."
                : "Choose a model for your next message. ChatGPT will receive recent messages after this turn finishes."
              : t(
                  providerSwitch.disabled
                    ? "A ready workspace and idle conversation are required to switch providers."
                    : "Select a model to review switching in this conversation.",
                )}
          </p>
        ) : null}

        <ModelReasoningMenu
          autoControl={
            !isPreviewing && activeProviderId === "codex"
              ? autoControl
              : undefined
          }
          workspace={workspace}
          existingThread={accountControl?.existingThread ?? false}
          showWorkspaceAccount={
            workspace && (!isPreviewing || workspaceProfiles.length > 0)
          }
          workspaceProfilePicker={
            claudeProfile ? (
              <OptionPicker
                label={workspaceRu ? "Аккаунт" : "Account"}
                value={String(
                  claudeProfile.items.find((item) => item.selected)?.value ??
                    claudeProfile.selectedLabel,
                )}
                options={claudeProfile.items.map((item) => ({
                  value: String(item.value),
                  label:
                    item.value === "default"
                      ? workspaceRu
                        ? "Текущий CLI"
                        : "Current CLI"
                      : item.label,
                }))}
                disabled={
                  accountControl?.existingThread ||
                  onAgentOptionChange === ignoreAgentOptionChange
                }
                onChange={(value) =>
                  onAgentOptionChange(claudeProfile.id, value)
                }
              />
            ) : workspaceProfiles.length > 0 ? (
              <OptionPicker
                label={workspaceRu ? "Аккаунт" : "Account"}
                value={activeProviderId}
                options={workspaceProfiles}
                disabled={!showProviderTabs || workspaceProfiles.length === 1}
                onChange={(value) => {
                  if (value !== activeProviderId) handleProviderSelect(value);
                }}
              />
            ) : null
          }
          workspaceAccountTarget={
            workspace && !isPreviewing && accountControl?.hasAccountControl
              ? accountControl.setAccountTarget
              : undefined
          }
          listRef={listRef}
          providerId={activeProviderId}
          provider={activeProvider}
          providerLabel={activeProviderLabel}
          listboxId={showSearchInput ? listboxId : undefined}
          optionId={optionDomId}
          modelIsLoading={activeModelIsLoading}
          isShowingModelError={isShowingModelError}
          hasModelOptions={hasActiveModelOptions}
          modelLoadError={
            activeModelLoadErrorMatches ? activeModelLoadError : null
          }
          modelLoadFailed={activeModelLoadFailed}
          navRows={navRows}
          highlightedIndex={highlightedIndex}
          autoMatches={
            !isSearching ||
            "auto".startsWith(searchQuery.trim().toLowerCase()) ||
            "авто".startsWith(searchQuery.trim().toLowerCase())
          }
          isSearching={isSearching}
          showMoreModels={showMoreModels}
          onToggleMoreModels={toggleShowMoreModels}
          moreModelOptions={filteredMoreModelOptions}
          moreModelsOpenedBy={moreModelsOpenedBy}
          onMoreModelsOpenedByChange={setMoreModelsOpenedBy}
          isPreviewing={isPreviewing}
          modelValue={modelValue}
          selectionBlocked={previewSelectionBlocked}
          onModelSelect={handleModelSelect}
          showReasoningSection={showReasoningSection}
          showReasoningPlaceholder={showReasoningPlaceholder}
          reasoningValue={activeReasoningValue}
          reasoningOptions={activeReasoningOptions}
          onReasoningSelect={handleReasoningSelect}
          serviceTierOptions={activeServiceTierOptions}
          serviceTierValue={serviceTierValue}
          onServiceTierChange={onServiceTierChange}
          agentSections={
            isPreviewing
              ? NO_AGENT_SECTIONS
              : claudeProfile
                ? agentSections.filter((item) => item !== claudeProfile)
                : agentSections
          }
          onAgentOptionChange={onAgentOptionChange}
          onStartHandoff={
            handoff !== undefined && !handoffMode && providerOptions.length > 0
              ? startHandoffMode
              : null
          }
        />
      </PopoverContent>
    </Popover>
  );
}

function HandoffModeHeader({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-1 bg-background px-2 pb-1 pt-1.5">
      <button
        type="button"
        aria-label="Exit handoff"
        onClick={onBack}
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-state-hover hover:text-foreground",
          LIST_HOVER_TRANSITION,
        )}
      >
        <Icon name="X" className="size-3.5" aria-hidden />
      </button>
      <span className="min-w-0 truncate text-xs font-normal text-subtle-foreground">
        Handoff to new thread
      </span>
    </div>
  );
}

function ResetBrowseStateOnContentUnmount({
  onReset,
}: {
  onReset: () => void;
}) {
  useEffect(() => onReset, [onReset]);
  return null;
}

interface ModelSearchInputProps {
  workspaceRu?: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (query: string) => void;
  onKeyDown: KeyboardEventHandler<HTMLInputElement>;
  listboxId: string;
  activeOptionId: string | undefined;
}

function ModelSearchInput({
  workspaceRu = false,
  inputRef,
  query,
  onQueryChange,
  onKeyDown,
  listboxId,
  activeOptionId,
}: ModelSearchInputProps) {
  return (
    <div
      data-model-search=""
      className="shrink-0 border-b border-border px-1.5 py-1"
    >
      <div className="relative">
        <Icon
          name="Search"
          className="pointer-events-none absolute left-1.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          ref={inputRef}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={workspaceRu ? "Поиск модели" : "Search models"}
          aria-label={workspaceRu ? "Найти модель" : "Search models"}
          role="combobox"
          aria-expanded
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={activeOptionId}
          className="h-7 border-0 bg-transparent pl-8 pr-2 text-xs text-foreground placeholder:text-subtle-foreground shadow-none focus-visible:ring-0"
        />
      </div>
    </div>
  );
}
