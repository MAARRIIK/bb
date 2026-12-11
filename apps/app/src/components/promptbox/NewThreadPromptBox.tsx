import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";
import { createPortal } from "react-dom";
import { TaskContextTarget } from "./task-context-target";
import { WorkspaceModelControl } from "@/components/pickers/WorkspaceModelControl";
import type { Host, ProjectSource } from "@bb/domain";
import type {
  SystemEnvironmentProvider,
  SystemMachineProvider,
} from "@bb/server-contract";
import type { ComposerView } from "@get-bb/plugin-sdk";
import type { ComposerSubmitExtras } from "@get-bb/plugin-sdk/internal/composer-handle";
import type { ComposerTextEffectSource } from "@/lib/composer-text-effects";
import { ComposerBannersSlot } from "@/components/plugin/PluginComposerBanners";
import { PROMPT_STACK_TRACK_CLASS } from "@/components/promptbox/banner/PromptStackCard";
import {
  composerScopeIdentity,
  type ComposerDraftStore,
  type PluginComposerHost,
  usePluginComposerStaticViewModel,
} from "@/components/plugin/plugin-composer-host";
import {
  ComposerExtensionHost,
  useComposerExtensionController,
} from "@/components/plugin/ComposerExtensionHost";
import {
  ExecutionControls,
  type ExecutionControlsProps,
  type ExecutionPermissionConfig,
} from "@/components/promptbox/ExecutionControls";
import {
  DEFAULT_COMPOSER_SCOPE,
  ComposerBox,
  type AttachmentsConfig,
  type HistoryConfig,
  type MentionMenuPlacement,
  type PromptBoxAction,
  type PromptBoxHandle,
  type TypeaheadConfig,
} from "@/components/promptbox/ComposerBox";
import { usePromptModePermissionDisplay } from "@/components/promptbox/usePromptModePermissionDisplay";
import { usePromptVoice } from "@/components/promptbox/usePromptVoice";
import {
  EnvironmentPickerUI,
  type EnvironmentPickerMachines,
  type EnvironmentPickerUIProps,
} from "@/components/pickers/EnvironmentPicker";
import { MachinePickerUI } from "@/components/pickers/MachinePicker";
import { parseEnvironmentValue } from "@/components/pickers/environment-picker-value";
import { PermissionModePicker } from "@/components/pickers/PermissionModePicker";
import {
  ProjectSelector,
  type ProjectSelectorCreateProjectConfig,
  type ProjectSelectorOption,
} from "@/components/pickers/ProjectSelector";
import {
  ReuseEnvironmentPicker,
  type ReuseThreadOption,
} from "@/components/pickers/ReuseEnvironmentPicker";
import {
  selectHosts,
  selectPrimaryHost,
  useHosts,
} from "@/hooks/queries/host-queries";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useSystemMachineProviders } from "@/hooks/queries/machine-provider-queries";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { TaskContextCell, TaskDestination } from "./TaskContext";

const NEW_THREAD_PROMPT_BOX_MIN_HEIGHT = 80;

export interface NewThreadEnvironmentConfig {
  value: string;
  sources: readonly ProjectSource[];
  host: EnvironmentPickerUIProps["host"];
  isLocal: EnvironmentPickerUIProps["isLocal"];
  machines?: EnvironmentPickerMachines | null;
  onRequestMachineSetup?: (host: Host) => void;
  disabled?: boolean;
  isLoading?: boolean;
  providers?: readonly SystemEnvironmentProvider[];
  providersByHostId?: EnvironmentPickerUIProps["providersByHostId"];
  machineProviders?: readonly SystemMachineProvider[];
  selectedProviderHostId?: string | null;
  inputsControlProviderIds?: ReadonlySet<string>;
  onSelectProvider?: EnvironmentPickerUIProps["onSelectProvider"];
  onSelectHost?: EnvironmentPickerUIProps["onSelectHost"];
  onSelectReuse?: EnvironmentPickerUIProps["onSelectReuse"];
}

export interface NewThreadWorktreeConfig {
  options: readonly ReuseThreadOption[];
  value: string | null;
  onChange: (environmentId: string) => void;
  disabled?: boolean;
}

export interface NewThreadProjectConfig {
  projects: readonly ProjectSelectorOption[];
  value: string | null;
  onChange: (projectId: string | null) => void;
  allowNoProject?: boolean;
  createProject?: ProjectSelectorCreateProjectConfig;
  disabled?: boolean;
  isLoading?: boolean;
  showChevronWhenDisabled?: boolean;
}

export interface NewThreadModeConfig {
  environment: NewThreadEnvironmentConfig;
  worktree: NewThreadWorktreeConfig;
  permission: ExecutionPermissionConfig;
  sessionOptionsControl?: ReactNode;
  accountControl?: ReactNode;
  environmentProviderInputsSlot?: ReactNode;
  machineProviderInputsSlot?: ReactNode;
  banner?: ReactNode;
}

interface NewThreadPromptBoxUIProps {
  contextLayout?: boolean;
  id?: string;

  draft: ComposerDraftStore;
  onSubmit: (extras?: ComposerSubmitExtras) => void | Promise<void>;
  focusRequest?: string;
  isSubmitting: boolean;
  disabled: boolean;
  disabledReason?: string;
  autoFocus?: boolean;
  pluginComposerHost?: PluginComposerHost | null;
  textEffects?: readonly ComposerTextEffectSource[];
  placeholder?: string;

  history: HistoryConfig;
  typeahead: TypeaheadConfig;
  attachments: AttachmentsConfig;
  promptActions?: readonly PromptBoxAction[];
  mentionMenuPlacement: MentionMenuPlacement;

  modeConfig: NewThreadModeConfig;

  project?: NewThreadProjectConfig;
  execution: ExecutionControlsProps;
}

function getNewThreadPromptPlaceholder(isProjectless: boolean): string {
  return isProjectless
    ? "Ask anything."
    : "Ask anything. @ to mention files, folders, or sections";
}

export const NewThreadPromptBoxUI = memo(function NewThreadPromptBoxUI({
  id,
  contextLayout,
  draft,
  onSubmit,
  focusRequest,
  isSubmitting,
  disabled,
  disabledReason,
  autoFocus,
  pluginComposerHost,
  textEffects,
  placeholder: placeholderOverride,
  history,
  typeahead,
  attachments,
  promptActions,
  mentionMenuPlacement,
  modeConfig,
  project,
  execution,
}: NewThreadPromptBoxUIProps) {
  const promptBoxRef = useRef<PromptBoxHandle>(null);
  useEffect(() => {
    if (focusRequest === undefined) return;
    promptBoxRef.current?.focusEnd();
  }, [focusRequest]);
  const focusDefault = useCallback(() => {
    promptBoxRef.current?.focusEnd();
    return promptBoxRef.current !== null;
  }, []);
  const voice = usePromptVoice(
    promptBoxRef,
    pluginComposerHost
      ? { ...pluginComposerHost, submit: () => onSubmit() }
      : undefined,
    pluginComposerHost ? composerScopeIdentity(pluginComposerHost.scope) : null,
  );
  const [composerLayout, setComposerLayout] =
    useState<ComposerView["layout"]>("expanded");
  const composerView = usePluginComposerStaticViewModel({
    scope: pluginComposerHost?.scope ?? DEFAULT_COMPOSER_SCOPE,
    layout: composerLayout,
    isRunning: false,
    isSubmitting,
  });
  const controller = useComposerExtensionController({
    host: pluginComposerHost ?? null,
    view: composerView,
    draft,
    focusDefault,
  });

  return (
    <ComposerExtensionHost
      controller={controller}
      defaultRenderer={
        <DefaultNewThreadComposer
          id={id}
          contextLayout={contextLayout}
          draft={draft}
          onSubmit={onSubmit}
          promptBoxRef={promptBoxRef}
          isSubmitting={isSubmitting}
          disabled={disabled}
          disabledReason={disabledReason}
          autoFocus={autoFocus}
          textEffects={textEffects}
          placeholder={placeholderOverride}
          history={history}
          typeahead={typeahead}
          attachments={attachments}
          promptActions={promptActions}
          mentionMenuPlacement={mentionMenuPlacement}
          modeConfig={modeConfig}
          project={project}
          execution={execution}
          voice={voice}
          onComposerLayoutChange={setComposerLayout}
          onFocusCommand={controller.focus}
        />
      }
    />
  );
});

interface DefaultNewThreadComposerProps extends Omit<
  NewThreadPromptBoxUIProps,
  "pluginComposerHost"
> {
  promptBoxRef: RefObject<PromptBoxHandle | null>;
  voice: ReturnType<typeof usePromptVoice>;
  onComposerLayoutChange: (layout: ComposerView["layout"]) => void;
  onFocusCommand: () => void;
}

const DefaultNewThreadComposer = memo(function DefaultNewThreadComposer({
  id,
  contextLayout,
  draft,
  onSubmit,
  promptBoxRef,
  isSubmitting,
  disabled,
  disabledReason,
  autoFocus,
  textEffects,
  placeholder: placeholderOverride,
  history,
  typeahead,
  attachments,
  promptActions,
  mentionMenuPlacement,
  modeConfig,
  project,
  execution,
  voice,
  onComposerLayoutChange,
  onFocusCommand,
}: DefaultNewThreadComposerProps) {
  const contextTarget = useContext(TaskContextTarget);
  const ru = useResolvedInterfaceLanguage() === "ru";
  const isProjectlessPrompt = project?.value === null;
  const placeholder =
    placeholderOverride ??
    (contextLayout && ru
      ? "Опишите задачу · @ — файлы · / — команды и навыки"
      : getNewThreadPromptPlaceholder(isProjectlessPrompt));
  const { permissionDisplayOverride, permissionPickerDisabledByPlanMode } =
    usePromptModePermissionDisplay({
      execution,
      draft,
      activePromptMode: null,
    });
  const submitTitle = isSubmitting
    ? "Submitting..."
    : execution.teamDestination === undefined && execution.model.isLoading
      ? "Loading models..."
      : "Submit (Enter)";
  const taskContext = contextLayout ? (
    <TaskContext
      project={project}
      modeConfig={modeConfig}
      destination={execution.teamDestination}
      ru={ru}
    />
  ) : null;

  return (
    <div
      data-app-composer=""
      data-app-composer-role="primary"
      data-promptbox-shell=""
      data-task-context-layout={contextLayout || undefined}
      className="w-full"
    >
      <div
        className={`mb-2 hidden gap-2 has-[>:not(:empty)]:grid ${PROMPT_STACK_TRACK_CLASS}`}
      >
        <ComposerBannersSlot ownerPlacement="before">
          {modeConfig.banner}
        </ComposerBannersSlot>
      </div>
      {contextTarget ? createPortal(taskContext, contextTarget) : taskContext}
      <ComposerBox
        id={id}
        promptBoxRef={promptBoxRef}
        draft={draft}
        onSubmit={onSubmit}
        textEffects={textEffects}
        onComposerLayoutChange={onComposerLayoutChange}
        history={history}
        typeahead={typeahead}
        mentionMenuPlacement={mentionMenuPlacement}
        attachments={attachments}
        promptActions={promptActions}
        voice={voice}
        submission={{
          isSubmitting,
          disabled,
          disabledReason,
          title: submitTitle,
        }}
        autoFocus={autoFocus}
        onFocusCommand={onFocusCommand}
        surface="new-thread"
        minHeight={NEW_THREAD_PROMPT_BOX_MIN_HEIGHT}
        placeholder={placeholder}
        executionControls={
          <>
            {contextLayout && execution.teamDestination === undefined ? (
              <span data-workspace-permission-control="">
                <PermissionModePicker
                  iconOnly
                  value={modeConfig.permission.value}
                  options={modeConfig.permission.options}
                  onChange={modeConfig.permission.onChange}
                  supported={modeConfig.permission.supported}
                  disabled={permissionPickerDisabledByPlanMode}
                  showChevronWhenDisabled={permissionPickerDisabledByPlanMode}
                  displayOverride={permissionDisplayOverride}
                />
              </span>
            ) : null}
            {contextLayout ? (
              <WorkspaceModelControl accountControl={modeConfig.accountControl}>
                <ExecutionControls {...execution} />
                {modeConfig.sessionOptionsControl}
              </WorkspaceModelControl>
            ) : (
              <ExecutionControls {...execution} />
            )}
          </>
        }
      />
      <div
        data-new-thread-footer=""
        className="mt-1 flex select-none items-center justify-between gap-2 px-3.5 max-md:mt-0 max-md:gap-1 max-md:px-1"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1">
          {contextLayout ? (
            <span
              data-workspace-submit-hint=""
              className="text-xs text-muted-foreground"
            >
              {ru ? "↵ Отправить · ⇧↵ Новая строка" : "↵ Send · ⇧↵ New line"}
            </span>
          ) : null}
          {!contextLayout && project ? (
            <ProjectSelector
              projects={project.projects}
              value={project.value}
              onChange={project.onChange}
              allowNoProject={project.allowNoProject ?? false}
              createProject={project.createProject}
              disabled={project.disabled}
              isLoading={project.isLoading}
              showChevronWhenDisabled={project.showChevronWhenDisabled}
              className="shrink-0"
            />
          ) : null}
          {!contextLayout ? (
            <EnvironmentSlot
              projectless={project?.value === null}
              environment={modeConfig.environment}
              worktree={modeConfig.worktree}
              environmentProviderInputsSlot={
                modeConfig.environmentProviderInputsSlot
              }
              machineProviderInputsSlot={modeConfig.machineProviderInputsSlot}
            />
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {contextLayout ? null : (
            <>
              {modeConfig.accountControl}
              {modeConfig.sessionOptionsControl}
            </>
          )}
          {!contextLayout && execution.teamDestination === undefined ? (
            <PermissionModePicker
              value={modeConfig.permission.value}
              options={modeConfig.permission.options}
              onChange={modeConfig.permission.onChange}
              supported={modeConfig.permission.supported}
              disabled={permissionPickerDisabledByPlanMode}
              showChevronWhenDisabled={permissionPickerDisabledByPlanMode}
              displayOverride={permissionDisplayOverride}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
});

export function TaskContext({
  project,
  modeConfig,
  destination,
  ru,
}: {
  project: NewThreadProjectConfig | undefined;
  modeConfig: NewThreadModeConfig;
  destination: string | undefined;
  ru: boolean;
}) {
  const environment = modeConfig.environment;
  const parsed = parseEnvironmentValue(environment.value);
  const provider =
    parsed?.type === "provider"
      ? environment.providers?.find(
          (candidate) => candidate.id === parsed.environmentProviderId,
        )
      : undefined;
  const branchInputs =
    modeConfig.environmentProviderInputsSlot &&
    ((provider?.pluginId === "environment-project-checkout" &&
      provider.id === "project-checkout") ||
      (provider?.pluginId === "environment-git-worktree" &&
        provider.id === "git-worktree"));
  const branch = modeConfig.worktree.options.find(
    (option) => option.environmentId === modeConfig.worktree.value,
  )?.branchName;
  return (
    <section
      data-task-context=""
      aria-label={ru ? "Контекст задачи" : "Task context"}
      className="mb-3 rounded-xl border border-border bg-card p-4"
    >
      <h2 className="mb-4 text-2xs uppercase tracking-wide text-muted-foreground">
        {ru ? "Контекст задачи" : "Task context"}
      </h2>
      <div className="grid grid-cols-2 gap-4 min-[900px]:grid-cols-5">
        <TaskContextCell
          icon="Folder"
          label={ru ? "Проект" : "Project"}
          note={ru ? "папка проекта" : "project folder"}
        >
          {project ? (
            <ProjectSelector
              {...project}
              allowNoProject={project.allowNoProject ?? false}
            />
          ) : (
            <span>—</span>
          )}
        </TaskContextCell>
        <TaskContextCell
          icon="ChildThread"
          label={ru ? "Кому" : "Recipient"}
          note={ru ? "команду выбираете вы" : "you choose the team"}
        >
          <TaskDestination
            name={destination}
            disabled={!project?.value || project.disabled === true}
            projectId={project?.value ?? null}
            ru={ru}
          />
        </TaskContextCell>
        <TaskContextCell
          icon="Laptop"
          label={ru ? "Где" : "Machine"}
          note={ru ? "место выполнения" : "execution host"}
        >
          {environment.machines && environment.onSelectHost ? (
            <MachinePickerUI
              hosts={environment.machines.hosts}
              localDaemonHostId={environment.machines.localDaemonHostId}
              primaryHostId={environment.machines.primaryHostId}
              selectedHostId={environment.host?.id ?? null}
              onChange={environment.onSelectHost}
              disabled={environment.disabled || environment.isLoading}
              machineProviders={environment.machineProviders}
              muted
            />
          ) : (
            <span
              className="block truncate py-1.5"
              title={environment.host?.name}
            >
              {environment.isLoading
                ? ru
                  ? "Загрузка…"
                  : "Loading…"
                : (environment.host?.name ??
                  (ru ? "Не выбрана" : "Not selected"))}
            </span>
          )}
        </TaskContextCell>
        <TaskContextCell
          icon="Copy"
          label={ru ? "Рабочая папка" : "Workspace"}
          note={ru ? "окружение и изоляция" : "environment and isolation"}
        >
          {project?.value === null &&
          (environment.providers?.length ?? 0) === 0 ? (
            <span className="block py-1.5">
              {ru ? "Выберите проект" : "Select a project"}
            </span>
          ) : (
            <EnvironmentSlot
              projectless={project?.value === null}
              environment={environment}
              worktree={modeConfig.worktree}
              environmentProviderInputsSlot={
                branchInputs ? null : modeConfig.environmentProviderInputsSlot
              }
              machineProviderInputsSlot={modeConfig.machineProviderInputsSlot}
            />
          )}
        </TaskContextCell>
        <TaskContextCell
          icon="GitBranch"
          label={ru ? "Ветка" : "Branch"}
          note={ru ? "настройки окружения" : "environment settings"}
        >
          {branchInputs ? (
            modeConfig.environmentProviderInputsSlot
          ) : (
            <span
              className="block truncate py-1.5"
              title={
                branch === undefined
                  ? ru
                    ? "После выбора папки"
                    : "Select a workspace"
                  : undefined
              }
            >
              {branch ?? "—"}
            </span>
          )}
        </TaskContextCell>
      </div>
    </section>
  );
}

interface EnvironmentSlotProps {
  projectless: boolean;
  environment: NewThreadEnvironmentConfig;
  worktree: NewThreadWorktreeConfig;
  environmentProviderInputsSlot?: ReactNode;
  machineProviderInputsSlot?: ReactNode;
}

export function EnvironmentSlot({
  projectless,
  environment,
  worktree,
  environmentProviderInputsSlot,
  machineProviderInputsSlot,
}: EnvironmentSlotProps) {
  const providers = (environment.providers ?? []).filter(
    (provider) => provider.requires.projectless === projectless,
  );
  const parsedEnvironment = useMemo(
    () => parseEnvironmentValue(environment.value),
    [environment.value],
  );
  const selectedProvider =
    parsedEnvironment?.type === "provider"
      ? providers.find(
          (provider) => provider.id === parsedEnvironment.environmentProviderId,
        )
      : undefined;
  const showReuseEnvironmentPicker = parsedEnvironment?.type === "reuse";
  const [environmentPickerOpen, setEnvironmentPickerOpen] = useState(false);
  const showEnvironmentPicker =
    !projectless ||
    environment.isLoading ||
    providers.length > 1 ||
    showReuseEnvironmentPicker ||
    selectedProvider?.machineInputs != null ||
    environmentPickerOpen;
  if (!showEnvironmentPicker) {
    return <ProjectlessMachineSlot environment={environment} />;
  }

  return (
    <>
      <EnvironmentPickerUI
        value={environment.value}
        projectless={projectless}
        open={environmentPickerOpen}
        onOpenChange={setEnvironmentPickerOpen}
        sources={environment.sources}
        host={environment.host}
        isLocal={environment.isLocal}
        machines={environment.machines}
        {...(!projectless && environment.onRequestMachineSetup
          ? { onRequestMachineSetup: environment.onRequestMachineSetup }
          : {})}
        disabled={environment.disabled}
        isLoading={environment.isLoading}
        providers={providers}
        providersByHostId={environment.providersByHostId}
        selectedProviderHostId={environment.selectedProviderHostId}
        inputsControlProviderIds={environment.inputsControlProviderIds}
        onSelectProvider={environment.onSelectProvider}
        onSelectHost={environment.onSelectHost}
        onSelectReuse={environment.onSelectReuse}
        className="shrink-0"
        muted
      />
      {showReuseEnvironmentPicker ? (
        <ReuseEnvironmentPicker
          muted
          options={worktree.options}
          value={worktree.value}
          onChange={worktree.onChange}
          disabled={worktree.disabled}
        />
      ) : null}
      {selectedProvider?.machineInputs !== undefined &&
      selectedProvider.machineInputs !== null
        ? machineProviderInputsSlot
        : null}
      {selectedProvider !== undefined && selectedProvider.inputs !== null
        ? environmentProviderInputsSlot
        : null}
    </>
  );
}

interface ProjectlessMachineSlotProps {
  environment: NewThreadEnvironmentConfig;
}

export function ProjectlessMachineSlot({
  environment,
}: ProjectlessMachineSlotProps) {
  const machines = environment.machines ?? null;
  const selectedProviderHostId = environment.selectedProviderHostId ?? null;
  const machineHosts = machines?.hosts;
  const availableHosts = useMemo(() => {
    const selectable = selectHosts(machineHosts, "persistent");
    const selected = machineHosts?.find(
      (candidate) => candidate.id === selectedProviderHostId,
    );
    return selected === undefined ||
      selectable.some((candidate) => candidate.id === selected.id)
      ? selectable
      : [...selectable, selected];
  }, [machineHosts, selectedProviderHostId]);
  const parsedEnvironment = useMemo(
    () => parseEnvironmentValue(environment.value),
    [environment.value],
  );
  const selectedProvider =
    parsedEnvironment?.type === "provider"
      ? environment.providers?.find(
          (provider) => provider.id === parsedEnvironment.environmentProviderId,
        )
      : undefined;
  const handleSelectProvider = environment.onSelectProvider;
  const handleMachineChange = useCallback(
    (hostId: string) => {
      if (
        selectedProvider !== undefined &&
        handleSelectProvider !== undefined
      ) {
        handleSelectProvider(selectedProvider, hostId);
      }
    },
    [handleSelectProvider, selectedProvider],
  );
  if (
    selectedProvider?.machineProviderId ||
    !machines ||
    availableHosts.length <= 1
  ) {
    return null;
  }
  return (
    <MachinePickerUI
      hosts={availableHosts}
      localDaemonHostId={machines.localDaemonHostId}
      primaryHostId={machines.primaryHostId}
      selectedHostId={
        selectedProvider !== undefined
          ? (environment.selectedProviderHostId ?? null)
          : null
      }
      onChange={handleMachineChange}
      disabled={environment.disabled}
      className="shrink-0"
      muted
      machineProviders={environment.machineProviders}
    />
  );
}

type NewThreadConnectedEnvironmentConfig = Omit<
  NewThreadEnvironmentConfig,
  "host" | "isLocal" | "machines"
>;

type NewThreadConnectedModeConfig = Omit<NewThreadModeConfig, "environment"> & {
  environment: NewThreadConnectedEnvironmentConfig;
};

export interface NewThreadPromptBoxProps extends Omit<
  NewThreadPromptBoxUIProps,
  "modeConfig"
> {
  modeConfig: NewThreadConnectedModeConfig;
}

export function NewThreadPromptBox({
  modeConfig: threadConfig,
  ...rest
}: NewThreadPromptBoxProps) {
  const { data: hosts } = useHosts();
  const systemConfigQuery = useSystemConfig();
  const { providers: machineProviders } = useSystemMachineProviders();
  const primaryHostId = systemConfigQuery.data?.primaryHostId ?? null;
  const availableHosts = useMemo(
    () => selectHosts(hosts, "persistent"),
    [hosts],
  );
  const primaryHost = useMemo(
    () => selectPrimaryHost(availableHosts, primaryHostId),
    [availableHosts, primaryHostId],
  );
  const { isLocalDaemonHost, localDaemonHostId } = useHostDaemon();

  const parsedEnvironment = parseEnvironmentValue(
    threadConfig.environment.value,
  );
  const selectedEnvironmentHostId =
    parsedEnvironment?.type === "provider"
      ? (threadConfig.environment.selectedProviderHostId ?? null)
      : null;
  const selectedHost =
    selectedEnvironmentHostId !== null
      ? (availableHosts.find((host) => host.id === selectedEnvironmentHostId) ??
        primaryHost)
      : primaryHost;
  const isLocalHost = selectedHost ? isLocalDaemonHost(selectedHost.id) : false;
  const machines = useMemo<EnvironmentPickerMachines | null>(
    () =>
      hosts
        ? { hosts: availableHosts, localDaemonHostId, primaryHostId }
        : null,
    [availableHosts, hosts, localDaemonHostId, primaryHostId],
  );

  const uiEnvironment = useMemo(
    () => ({
      ...threadConfig.environment,
      machineProviders:
        threadConfig.environment.machineProviders ?? machineProviders,
      host: selectedHost,
      isLocal: isLocalHost,
      machines,
    }),
    [
      threadConfig.environment,
      machineProviders,
      selectedHost,
      isLocalHost,
      machines,
    ],
  );
  return (
    <NewThreadPromptBoxUI
      {...rest}
      modeConfig={{ ...threadConfig, environment: uiEnvironment }}
    />
  );
}
