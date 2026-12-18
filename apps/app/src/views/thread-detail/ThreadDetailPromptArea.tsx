import {
  submitFollowUp,
  stageChatGPT,
  useNextChatGPT,
} from "./CodexChatAccount";
import { useCreateThreadQueuedMessage } from "@/hooks/mutations/thread-runtime-mutations";
import type { AutoDecision } from "@bb/domain";
import {
  autoAction,
  codexAutoUiEnabled,
  useCodexAuto,
} from "@/components/pickers/codex-auto-control";
import { useInterfaceTranslation } from "@/lib/interface-language";
import { useAgentTeamDestination } from "@/hooks/queries/agent-team-queries";
import { createCoreComposerActions } from "@/lib/plugin-composer-handle";
import { visibleQueuedMessages } from "@/lib/queued-system-notice";
import { useQueuedMessagesExpanded } from "@/components/promptbox/banner/queued-messages-expanded";
import type { MachineRemovalStatus } from "@/lib/machine-removal-display";
import { ThreadMachineStatus } from "@/components/promptbox/banner/ThreadMachineStatus";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useImmediateRouteNavigate } from "@/components/ui/app-route-anchor";
import type { IconName } from "@bb/shared-ui/icon";
import type { PromptMentionLinkResolver } from "@bb/client-core";
import {
  getFollowUpPromptPlaceholder,
  getCompactFollowUpPromptPlaceholder,
} from "@/components/promptbox/follow-up-placeholder";
import { DEFAULT_SERVICE_TIER, PERSONAL_PROJECT_ID } from "@bb/domain";
import type {
  PermissionMode,
  ReasoningLevel,
  ServiceTier,
  PendingInteraction,
  PromptInput,
  ThreadQueuedMessage,
  ThreadTimelineActivePromptMode,
  ThreadTimelineModelFallback,
  ThreadTimelinePendingTodos,
  ThreadWithRuntime,
} from "@bb/domain";
import type {
  ProviderCommand,
  ThreadTimelineSessionOption,
  SendMessageRequest,
  ThreadTimelineResponse,
  TimelineWorkflowWorkRow,
} from "@bb/server-contract";
import type { ExperimentalComposerSelection } from "@get-bb/plugin-sdk";
import type { ComposerSubmitExtras } from "@get-bb/plugin-sdk/internal/composer-handle";
import {
  readExecutionSelection,
  resolveComposerSelectionDeadline,
  useCommittedComposerState,
  waitForSettledComposerState,
  waitUntilComposerStateSettled,
  type CommittedComposerState,
  type CommittedComposerStateController,
} from "@/components/promptbox/composer-selection-settle";
import { ThreadPendingInteractionBanners } from "@/components/thread/pending-interactions/ThreadPendingInteractionBanner";
import {
  type ComposerDraftStore,
  type PluginComposerHost,
  useComposerHostDraftNotifier,
  useComposerHostSelection,
  usePublishPluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import {
  ThreadChildThreadsBanner,
  ThreadPromptContextBanner,
  type ThreadPromptParentThreadSection,
  type ThreadPromptChildThreadsSection,
} from "@/components/promptbox/banner/ThreadPromptContextBanner";
import { ThreadTodoCard } from "@/components/promptbox/banner/ThreadTodoCard";
import { ThreadPromptModeCard } from "@/components/promptbox/banner/ThreadPromptModeCard";
import { ThreadWorkflowStack } from "@/components/promptbox/banner/ThreadWorkflowStack";
import { ThreadBackgroundCommandsCard } from "@/components/promptbox/banner/ThreadBackgroundCommandsCard";
import { ThreadModelFallbackCard } from "@/components/promptbox/banner/ThreadModelFallbackCard";
import { InlineMessageEditorFrame } from "@/components/promptbox/InlineMessageEditorFrame";
import type { ModelReasoningPickerSelection } from "@/components/pickers/ModelReasoningPicker";
import { ThreadProviderSwitchDialog } from "./ThreadProviderSwitch";
import { QueuedMessageAssignment } from "./QueuedMessageAssignment";
import { QueueDraftWithModel } from "./QueueDraftWithModel";
import {
  buildSessionOptionMenuSections,
  sessionOptionViewSelections,
  SessionOptionsMenu,
  splitSessionOptionsByPlacement,
  type SessionOptionChoices,
} from "@/components/pickers/SessionOptionsMenu";
import { useThreadSessionOptionChoices } from "./useThreadSessionOptionChoices";
import { useDraftSubmission } from "./useDraftSubmission";
import {
  LazyQueuedMessagesList,
  QueuedMessagesPendingCard,
  type QueuedMessageInlineEditor,
} from "@/components/promptbox/banner/LazyQueuedMessagesList";
import {
  ThreadDetailsButton,
  ThreadEnvironmentSummary,
} from "@/components/promptbox/ThreadEnvironmentSummary";
import type { MachineLabelHost } from "@/components/machines/MachineLabel";
import type { MachineProviderPresentation } from "@/components/plugin/MachineProviderIcon";
import type { WorkspaceCheckoutDisplay } from "@bb/shared-ui/lib/workspace-checkout-display";
import { useComposerTextEffects } from "@/lib/composer-text-effects";
import { useLatestRef } from "@/hooks/useLatestRef";
import {
  getPromptDraftAccessor,
  sendPromptDraft,
} from "@/hooks/usePromptDraftStorage";
import { appToast } from "@/components/ui/app-toast";
import { useThreadCreationOptions } from "@/hooks/useThreadCreationOptions";
import { useProjectDisplayName } from "@/hooks/queries/sidebar-navigation-query";
import {
  useActiveComposerDraft,
  useComposerAttachmentUploads,
  useDraftAttachmentUploads,
  useComposerTypeahead,
  useInlineQueuedMessageEditing,
  useQueuedMessageActions,
  type InlineQueuedMessageEditState,
} from "@/components/thread/composer";
import {
  useCreateThread,
  useCancelThreadPlan,
  useStopThread,
} from "@/hooks/mutations/thread-runtime-mutations";
import {
  useRestoreThreadEnvironment,
  useUnarchiveThread,
} from "@/hooks/mutations/thread-state-mutations";
import { orderPendingInteractions } from "@/hooks/queries/thread-queries";
import {
  useThreadQueuedMessages,
  useThreadPromptHistory,
} from "@/hooks/queries/thread-panel-queries";
import { useThreadDefaultExecutionOptions } from "@/hooks/queries/thread-default-execution-options-query";
import {
  getMutationErrorMessage,
  reportMutationError,
} from "@/lib/mutation-errors";
import { promptHistoryEntriesToDrafts } from "@/lib/prompt-history";
import { usePromptHistoryEnabled } from "@/hooks/usePromptHistoryEnabled";
import { getThreadRoutePath } from "@/lib/route-paths";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import {
  buildThreadHandoffCreateRequest,
  buildThreadHandoffFollowUpDraft,
  stripLeadingThreadHandoffCommand,
  stripThreadHandoffPrefix,
  THREAD_HANDOFF_COMMAND_SUGGESTION,
  threadHandoffDraftAfterSourceRemoved,
  type ThreadHandoffCreateSeed,
} from "@bb/client-core";
import {
  emptyPromptDraftState,
  promptDraftToInput,
  type PromptDraftAttachment,
  type PromptDraftState,
} from "@bb/client-core";
import {
  FollowUpPromptBox,
  type FollowUpComposerProps,
  type FollowUpPromptBoxProps,
  type FollowUpSubmitMode,
} from "@/components/promptbox/FollowUpPromptBox";
import type { SendMessageMutationLike } from "./threadDetailMutationTypes";
import { useTimeHasPassed } from "@/hooks/useTimeHasPassed";
import {
  buildAutoFollowUpRequest,
  buildFollowUpSubmitMode,
  buildFollowUpShortcutRequest,
  canCompactBeforeSend,
  canSubmitFollowUpShortcut,
  resolveDefaultExecutionOptionsState,
  shouldQueueFollowUpMessage,
  type FollowUpExecutionSelection,
} from "@bb/client-core";

const ignoreReportedSubmitError = () => {};
const ignorePermissionModeChange = () => {};

export interface ThreadDetailSentMessageEdit {
  draft: PromptDraftState;
  hostElement: HTMLDivElement | null;
  isSubmitting: boolean;
  operationId: string;
  onCancel: () => void;
  onSubmit: (target: {
    execution: FollowUpExecutionSelection;
    input: PromptInput[];
  }) => void;
  updateDraft: (
    update: (current: PromptDraftState) => PromptDraftState,
  ) => void;
}

const NO_SESSION_OPTION_SELECTIONS: SessionOptionChoices = {};
const EMPTY_QUEUED_MESSAGES: readonly ThreadQueuedMessage[] = [];
const NO_INLINE_EDITOR_SELECTION: ExperimentalComposerSelection = {};

export type ThreadComposerPermissionPolicy = "editable" | "snapshot";

interface ThreadDetailPromptAreaProps {
  workspaceLayout?: boolean;
  canRestoreEnvironment: boolean;
  composerId: string;
  isPrimaryComposer: boolean;
  permissionPolicy: ThreadComposerPermissionPolicy;
  contextWindowUsage?: ThreadTimelineResponse["contextWindowUsage"];
  environmentCheckout?: WorkspaceCheckoutDisplay;
  environmentCompactLabel?: string;
  environmentGoneStatus: "destroyed" | MachineRemovalStatus | null;
  environmentHostId?: string;
  environmentHost?: MachineLabelHost;
  environmentMachineProvider?: MachineProviderPresentation | null;
  environmentIcon?: IconName;
  environmentLabel?: string;
  environmentProviderName?: string;
  onCreateNewThreadInEnvironment?: () => void;
  onOpenThreadInfo?: () => void;
  pendingInteractions: readonly PendingInteraction[];
  queuedMessageCount: number;
  projectId: string;
  resolveMentionLink: PromptMentionLinkResolver;
  pendingTodos: ThreadTimelinePendingTodos | null;
  activePromptMode: ThreadTimelineActivePromptMode | null;
  providerCommands: readonly ProviderCommand[] | null;
  sessionOptions: readonly ThreadTimelineSessionOption[] | null;
  modelFallback: ThreadTimelineModelFallback | null;
  activeWorkflows: TimelineWorkflowWorkRow[];
  activeBackgroundCommands: TimelineWorkflowWorkRow[];
  parentThreadSection: ThreadPromptParentThreadSection | null;
  childThreadsSection: ThreadPromptChildThreadsSection | null;
  contextEnvironmentId: string | null;
  sendMessage: SendMessageMutationLike;
  sentMessageEdit?: ThreadDetailSentMessageEdit;
  steerActiveThreadOnEnter: boolean;
  composerFocusRequestKey: string | number;
  thread: ThreadWithRuntime;
}

interface InlineDraftComposerOptions {
  attachments: FollowUpPromptBoxProps["attachments"];
  canModifierSubmit: boolean;
  compactPromptPlaceholder: string;
  composerId: string;
  draft: ComposerDraftStore;
  editFocusNonce: number;
  execution: FollowUpPromptBoxProps["execution"];
  executionReadOnly: boolean;
  focusSessionKey: string | number;
  historyResetKey: string;
  isSubmitting: boolean;
  onEscape?: FollowUpComposerProps["onEscape"];
  onSelectHistoryEntry: (draft: PromptDraftState) => void;
  permission: FollowUpPromptBoxProps["permission"];
  permissionReadOnly: boolean;
  pluginComposerHost: PluginComposerHost;
  promptActions: FollowUpPromptBoxProps["promptActions"];
  promptPlaceholder: string;
  submit: () => void;
  submitMode: FollowUpSubmitMode;
  submitTitle?: string;
  suppressPluginComposerCustomizations?: boolean;
  textEffects: FollowUpPromptBoxProps["textEffects"];
  threadRuntimeDisplayStatus: FollowUpComposerProps["threadRuntimeDisplayStatus"];
  typeahead: FollowUpPromptBoxProps["typeahead"];
  collapseResetKey: string;
}

function buildInlineDraftComposer(options: InlineDraftComposerOptions) {
  return (
    <FollowUpPromptBox
      id={options.composerId}
      attachments={options.attachments}
      stack={null}
      composer={{
        history: {
          entries: [],
          onSelectEntry: options.onSelectHistoryEntry,
          resetKey: options.historyResetKey,
        },
        isFollowUpSubmitting: options.isSubmitting,
        draft: options.draft,
        onModifierSubmit: options.submit,
        onSubmit: options.submit,
        onEscape: options.onEscape,
        submitTitle: options.submitTitle,
        compactPromptPlaceholder: options.compactPromptPlaceholder,
        promptPlaceholder: options.promptPlaceholder,
        canModifierSubmit: options.canModifierSubmit,
        steerActiveThreadOnEnter: false,
        submitMode: options.submitMode,
        threadRuntimeDisplayStatus: options.threadRuntimeDisplayStatus,
      }}
      pluginComposerHost={options.pluginComposerHost}
      pluginComposerScope={options.pluginComposerHost.scope}
      suppressPluginComposerCustomizations={
        options.suppressPluginComposerCustomizations
      }
      textEffects={options.textEffects}
      environmentSummary={null}
      contextWindowUsage={null}
      execution={options.execution}
      executionReadOnly={options.executionReadOnly}
      permission={options.permission}
      permissionReadOnly={options.permissionReadOnly}
      typeahead={options.typeahead}
      promptActions={options.promptActions}
      collapseResetKey={options.collapseResetKey}
      preferExpanded
      focusEndKey={`${options.focusSessionKey}:${options.editFocusNonce}`}
      isPrimaryComposer={false}
      showScrollToBottomButton={false}
    />
  );
}

interface ThreadComposerSelectionState extends CommittedComposerState {
  selectedProviderId: string;
  selectedThreadModel: string;
  reasoningLevel: ReasoningLevel;
  serviceTier: ServiceTier | undefined;
  supportsServiceTier: boolean;
  permissionMode: PermissionMode;
  providerIds: readonly string[];
  isHandoffSelection: boolean;
  changeProvider: (providerId: string) => void;
  changeModel: (model: string) => void;
  handoffSelect: (selection: ModelReasoningPickerSelection) => void;
  changeReasoning: (level: ReasoningLevel) => void;
  changeServiceTier: (tier: ServiceTier | undefined) => void;
  changePermissionMode: (mode: PermissionMode) => void;
}

type InlineQueuedMessageEditSession = Pick<
  InlineQueuedMessageEditState,
  "editSessionId" | "queuedMessageId"
>;

function isInlineQueuedMessageEditSession(
  current: InlineQueuedMessageEditState | null,
  session: InlineQueuedMessageEditSession,
): current is InlineQueuedMessageEditState {
  return (
    current?.editSessionId === session.editSessionId &&
    current.queuedMessageId === session.queuedMessageId
  );
}

const ENDED_EDIT_SESSION_DRAFT = emptyPromptDraftState();

function readInlineQueuedMessageDraft(
  editStateRef: RefObject<InlineQueuedMessageEditState | null>,
  session: InlineQueuedMessageEditSession,
  fallback: PromptDraftState,
): PromptDraftState {
  const current = editStateRef.current;
  return isInlineQueuedMessageEditSession(current, session)
    ? current.draft
    : fallback;
}

function writeInlineQueuedMessageDraft(
  editStateRef: RefObject<InlineQueuedMessageEditState | null>,
  session: InlineQueuedMessageEditSession,
  draft: PromptDraftState,
  commit: (next: InlineQueuedMessageEditState) => void,
): void {
  const current = editStateRef.current;
  if (isInlineQueuedMessageEditSession(current, session)) {
    commit({ ...current, draft });
  }
}

function isInlineQueuedMessageEditSessionActive(
  editStateRef: RefObject<InlineQueuedMessageEditState | null>,
  session: InlineQueuedMessageEditSession,
): boolean {
  return isInlineQueuedMessageEditSession(editStateRef.current, session);
}

function isSentMessageEditActive(
  sentMessageEditRef: RefObject<ThreadDetailSentMessageEdit | undefined>,
  operationId: string,
): boolean {
  return sentMessageEditRef.current?.operationId === operationId;
}

function readSentMessageEditDraft(
  sentMessageEditRef: RefObject<ThreadDetailSentMessageEdit | undefined>,
  operationId: string,
  fallback: PromptDraftState,
): PromptDraftState {
  const current = sentMessageEditRef.current;
  return current?.operationId === operationId ? current.draft : fallback;
}

function writeSentMessageEditDraft(
  sentMessageEditRef: RefObject<ThreadDetailSentMessageEdit | undefined>,
  operationId: string,
  nextDraft: PromptDraftState,
): void {
  const current = sentMessageEditRef.current;
  if (current?.operationId === operationId) {
    current.updateDraft(() => nextDraft);
  }
}

async function applyThreadComposerSelection(
  selectionState: CommittedComposerStateController<ThreadComposerSelectionState>,
  selection: ExperimentalComposerSelection,
): Promise<ExperimentalComposerSelection> {
  const deadline = resolveComposerSelectionDeadline();
  const { observer } = selectionState;
  let state = await observer.waitUntil(() => true, deadline);
  const settle = async (requireSettled: boolean) => {
    state = await waitForSettledComposerState(
      selectionState,
      deadline,
      requireSettled,
    );
  };
  const ensureSettled = async () => {
    if (state.isSettled) return;
    state = await waitUntilComposerStateSettled(selectionState, deadline);
  };
  if (selection.providerId !== undefined) await ensureSettled();
  if (
    selection.providerId !== undefined &&
    selection.providerId !== state.selectedProviderId &&
    state.providerIds.includes(selection.providerId)
  ) {
    state.changeProvider(selection.providerId);
    await settle(true);
  }
  const providerMatches =
    selection.providerId === undefined ||
    state.selectedProviderId === selection.providerId;
  if (providerMatches && selection.model !== undefined) {
    await ensureSettled();
    if (state.isHandoffSelection) {
      state.handoffSelect({
        providerId: state.selectedProviderId,
        model: selection.model,
        reasoningLevel: selection.reasoningLevel ?? state.reasoningLevel,
      });
    } else {
      state.changeModel(selection.model);
    }
    await settle(false);
  }
  if (providerMatches && selection.reasoningLevel !== undefined) {
    await ensureSettled();
    state.changeReasoning(selection.reasoningLevel);
    await settle(false);
  }
  if (selection.serviceTier !== undefined && state.supportsServiceTier) {
    state.changeServiceTier(selection.serviceTier);
    await settle(false);
  }
  if (selection.permissionMode !== undefined) {
    state.changePermissionMode(selection.permissionMode);
    await settle(false);
  }
  await settle(true);
  return readExecutionSelection(state);
}

async function runWhileFollowUpShortcutSending(
  setSending: (sending: boolean) => void,
  task: () => Promise<void>,
): Promise<void> {
  setSending(true);
  try {
    await task();
  } finally {
    setSending(false);
  }
}

async function runWhileCreatingHandoffThread(
  creatingRef: RefObject<boolean>,
  task: () => Promise<void>,
): Promise<void> {
  creatingRef.current = true;
  try {
    await task();
  } finally {
    creatingRef.current = false;
  }
}

export function ThreadDetailPromptArea({
  workspaceLayout,
  canRestoreEnvironment,
  composerId,
  isPrimaryComposer,
  permissionPolicy,
  contextWindowUsage,
  environmentCheckout,
  environmentCompactLabel,
  environmentGoneStatus,
  environmentHostId,
  environmentHost,
  environmentMachineProvider,
  environmentIcon,
  environmentLabel,
  environmentProviderName,
  onCreateNewThreadInEnvironment,
  onOpenThreadInfo,
  pendingInteractions,
  queuedMessageCount,
  projectId,
  resolveMentionLink,
  pendingTodos,
  activePromptMode,
  providerCommands,
  sessionOptions,
  modelFallback,
  activeWorkflows,
  activeBackgroundCommands,
  parentThreadSection,
  childThreadsSection,
  contextEnvironmentId,
  sendMessage,
  sentMessageEdit,
  steerActiveThreadOnEnter,
  composerFocusRequestKey,
  thread,
}: ThreadDetailPromptAreaProps) {
  const navigate = useImmediateRouteNavigate();
  const { t, language: autoLanguage } = useInterfaceTranslation();
  const destinationQuery = useAgentTeamDestination(thread.id, thread.projectId);
  const destination = destinationQuery.data;
  const teamMode =
    destination?.kind === "team" || destination?.kind === "team-unconfigured";
  const destinationBlocked =
    destinationQuery.isPending ||
    destinationQuery.isError ||
    destination?.kind === "team-unconfigured";
  const teamDestinationLabel =
    destination?.kind === "team"
      ? destination.name
      : destination?.kind === "team-unconfigured"
        ? t("Attach a project team to continue")
        : undefined;
  const defaultExecutionOptionsQuery = useThreadDefaultExecutionOptions(
    thread.id,
    {
      enabled: true,
    },
  );
  const defaultExecutionOptions = defaultExecutionOptionsQuery.data;
  const verifiedDefaultExecutionOptions =
    defaultExecutionOptionsQuery.isPlaceholderData
      ? undefined
      : defaultExecutionOptions;
  const hasResolvedDefaultExecutionOptions =
    verifiedDefaultExecutionOptions !== undefined;
  const hasConcreteDefaultExecutionOptions =
    verifiedDefaultExecutionOptions !== undefined &&
    verifiedDefaultExecutionOptions !== null;
  const defaultExecutionOptionsState = resolveDefaultExecutionOptionsState({
    hasConcreteDefaultExecutionOptions,
    hasResolvedDefaultExecutionOptions,
    isError: defaultExecutionOptionsQuery.isError,
  });
  const isDefaultExecutionOptionsLoading =
    !teamMode && defaultExecutionOptionsState === "loading";
  const queuedMessagesQuery = useThreadQueuedMessages(thread.id, {
    enabled: true,
  });
  const queuedMessages = queuedMessagesQuery.data ?? EMPTY_QUEUED_MESSAGES;
  const drawerQueuedMessages = useMemo(
    () => visibleQueuedMessages(queuedMessages),
    [queuedMessages],
  );
  const queuedMessagesPending =
    queuedMessagesQuery.data === undefined && queuedMessageCount > 0;
  const queuedMessagesRef =
    useLatestRef<readonly ThreadQueuedMessage[]>(queuedMessages);
  const [bottomPluginFocusNonce, setBottomPluginFocusNonce] = useState(0);
  const [editFocusNonce, setEditFocusNonce] = useState(0);
  const focusBottomPluginComposer = useCallback(() => {
    setBottomPluginFocusNonce((nonce) => nonce + 1);
  }, []);
  const focusInlinePluginComposer = useCallback(() => {
    setEditFocusNonce((nonce) => nonce + 1);
  }, []);
  const sentMessageEditRef = useLatestRef(sentMessageEdit);
  const clearInlineAttachmentErrorRef = useRef<() => void>(() => {});
  const {
    inlineEditingQueuedMessage,
    inlineEditingQueuedMessageRef,
    commitInlineQueuedMessage,
    updateInlineQueuedMessage,
    dismissInlineQueuedMessageEditor,
    abandonInlineQueuedMessageEdit,
    beginEditQueuedMessage,
    queuedMessageDraftSession,
  } = useInlineQueuedMessageEditing({
    ownerThreadId: thread.id,
    queuedMessages,
    onBeginEdit: () => {
      clearInlineAttachmentErrorRef.current();
      setEditFocusNonce((nonce) => nonce + 1);
    },
    onUnsavedEditLost: (draft) => {
      getPromptDraftAccessor({
        kind: "thread",
        projectId,
        threadId: thread.id,
      }).restoreUnsent(draft);
      appToast.warning("Your queued message edit is in the composer", {
        description: "The message left the queue before the edit was saved.",
      });
    },
  });
  const inlineDraftSession = queuedMessageDraftSession;
  const inlineProviderId =
    inlineEditingQueuedMessage?.providerId ?? thread.providerId;
  const inlineExecutionReadOnly = inlineProviderId !== thread.providerId;
  const inlineDraftSessionRef = useLatestRef(inlineDraftSession);
  const promptHistoryEnabled = usePromptHistoryEnabled();
  const { data: promptHistoryEntries = [] } = useThreadPromptHistory(
    thread.id,
    {
      enabled: promptHistoryEnabled,
    },
  );
  const stopThread = useStopThread();
  const cancelThreadPlan = useCancelThreadPlan();
  const unarchiveThread = useUnarchiveThread();
  const restoreThreadEnvironment = useRestoreThreadEnvironment();
  const createThread = useCreateThread();
  const { mutateAsync: queueForAccount } = useCreateThreadQueuedMessage();
  const projectName = useProjectDisplayName(
    thread.projectId === PERSONAL_PROJECT_ID ? undefined : thread.projectId,
  );
  const {
    promptDraft,
    hasPromptDraftInput,
    inlineComposerDraftInput,
    updateActiveComposerAttachments,
  } = useActiveComposerDraft({
    draftScope: {
      kind: "thread",
      projectId,
      threadId: thread.id,
    },
    inlineDraft: inlineEditingQueuedMessage?.draft ?? null,
    inlineSessionRef: inlineDraftSessionRef,
  });
  const {
    isSubmitting: isDraftSubmitting,
    submitDraft,
    identifyRequest,
  } = useDraftSubmission(promptDraft.storageKey);
  const subscribeInlineQueuedDraft = useComposerHostDraftNotifier(
    inlineEditingQueuedMessage?.draft ?? null,
  );
  const subscribeSentMessageEditDraft = useComposerHostDraftNotifier(
    sentMessageEdit?.draft ?? null,
  );
  const updateSentMessageEditDraft = sentMessageEdit?.updateDraft;
  const addSentMessageEditAttachment = useCallback(
    (attachment: PromptDraftAttachment) => {
      updateSentMessageEditDraft?.((current) =>
        current.attachments.some(
          (existing) => existing.path === attachment.path,
        )
          ? current
          : {
              ...current,
              attachments: [...current.attachments, attachment],
            },
      );
    },
    [updateSentMessageEditDraft],
  );
  const {
    bottomAttachmentError,
    setBottomAttachmentError,
    handleAttachBottomFiles,
    isAttachingBottomFiles,
    bottomPendingUploads,
    inlineAttachmentError,
    setInlineAttachmentError,
    handleAttachInlineFiles,
    isAttachingInlineFiles,
    inlinePendingUploads,
  } = useComposerAttachmentUploads({
    projectId,
    draftStorageKey: promptDraft.storageKey,
    addDraftAttachment: promptDraft.addAttachment,
    inlineEditSessionId: inlineDraftSession?.editSessionId ?? null,
    inlineSessionRef: inlineDraftSessionRef,
  });
  const {
    attachmentError: sentMessageAttachmentError,
    handleAttachFiles: handleAttachSentMessageFiles,
    isAttachingFiles: isAttachingSentMessageFiles,
    pendingUploads: sentMessagePendingUploads,
  } = useDraftAttachmentUploads({
    projectId,
    target: sentMessageEdit
      ? {
          key: sentMessageEdit.operationId,
          addAttachment: addSentMessageEditAttachment,
        }
      : null,
  });
  useLayoutEffect(() => {
    clearInlineAttachmentErrorRef.current = () =>
      setInlineAttachmentError(null);
  }, [setInlineAttachmentError]);
  const promptTextEffects = useComposerTextEffects(promptDraft.storageKey);
  const queuedComposerTextEffects = useComposerTextEffects(
    inlineEditingQueuedMessage
      ? `queued-message:${thread.id}:${inlineEditingQueuedMessage.queuedMessageId}:${inlineEditingQueuedMessage.editSessionId}`
      : null,
  );
  const sentMessageComposerTextEffects = useComposerTextEffects(
    sentMessageEdit
      ? `sent-message:${thread.id}:${sentMessageEdit.operationId}`
      : null,
  );
  const [expandedBannerSegment, setExpandedBannerSegment] = useState<
    string | null
  >(null);
  const [isChildThreadsExpanded, setIsChildThreadsExpanded] = useState(false);
  const [isTodoExpanded, setIsTodoExpanded] = useState(false);
  const [expandedWorkflowIds, setExpandedWorkflowIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const toggleWorkflowExpanded = useCallback((workflowId: string) => {
    setExpandedWorkflowIds((current) => {
      const next = new Set(current);
      if (!next.delete(workflowId)) {
        next.add(workflowId);
      }
      return next;
    });
  }, []);
  const [workflowStackExpandedThreadId, setWorkflowStackExpandedThreadId] =
    useState<string | null>(null);
  const runningWorkflowCount = activeWorkflows.filter(
    (workflow) => workflow.status === "pending",
  ).length;
  if (workflowStackExpandedThreadId !== null && runningWorkflowCount < 2) {
    setWorkflowStackExpandedThreadId(null);
  }
  const isWorkflowStackExpanded = workflowStackExpandedThreadId === thread.id;
  const [queueExpanded, setQueueExpanded] = useQueuedMessagesExpanded({
    threadId: thread.id,
    queuedMessages:
      queuedMessagesQuery.data === undefined ? null : drawerQueuedMessages,
  });
  const [isBackgroundCommandsExpanded, setIsBackgroundCommandsExpanded] =
    useState(false);
  const [isFollowUpShortcutSending, setIsFollowUpShortcutSending] =
    useState(false);
  const promptHistoryDrafts = useMemo(
    () => promptHistoryEntriesToDrafts(promptHistoryEntries),
    [promptHistoryEntries],
  );
  const [handoffSourceSelection, setHandoffSourceSelection] = useState<{
    threadId: string;
    execution: ModelReasoningPickerSelection;
    serviceTier: ServiceTier | undefined;
    permissionMode: PermissionMode;
    overriddenFallbackIdentity: string | null;
  } | null>(null);
  const isHandoffSelection =
    !teamMode && handoffSourceSelection?.threadId === thread.id;
  const sessionOptionChoices = useThreadSessionOptionChoices({
    threadId: thread.id,
    options: sessionOptions,
  });
  const placedSessionOptions = useMemo(
    () => splitSessionOptionsByPlacement(sessionOptions ?? []),
    [sessionOptions],
  );
  const liveSessionOptionSelections = useMemo(
    () =>
      isHandoffSelection
        ? NO_SESSION_OPTION_SELECTIONS
        : sessionOptionViewSelections(
            sessionOptions ?? [],
            sessionOptionChoices.choices,
          ),
    [isHandoffSelection, sessionOptionChoices.choices, sessionOptions],
  );
  const pickerSessionOptionSections = useMemo(
    () =>
      buildSessionOptionMenuSections(
        placedSessionOptions.picker,
        sessionOptionChoices.choices,
      ),
    [placedSessionOptions.picker, sessionOptionChoices.choices],
  );
  const {
    executionOptionsRouting,
    selectedProviderId,
    setSelectedProviderId,
    setProviderModelReasoning,
    providers,
    providerOptions,
    hasMultipleProviders,
    selectedProviderComposerActions,
    selectedModel,
    setSelectedModel,
    serviceTier,
    setServiceTier,
    reasoningLevel,
    setReasoningLevel,
    permissionMode: selectedPermissionMode,
    setPermissionMode: setSelectedPermissionMode,
    activeModel,
    modelOptions,
    moreModelOptions,
    isLoadingModels,
    modelCatalogIsSettled,
    modelLoadFailed,
    modelLoadError,
    reasoningOptions,
    isLoadingReasoning,
    resolveReasoningForModel,
    permissionModeOptions,
    supportsPermissionModeSelection,
    supportsServiceTier,
    serviceTierSupportByProvider,
    serviceTierOptions,
    executionInputSources,
  } = useThreadCreationOptions({
    enabled: thread.archivedAt === null,
    environmentId: thread.environmentId ?? undefined,
    environmentHostId,
    scope: "component-local",
    resetKey: thread.id,
    sessionOptionSelections: liveSessionOptionSelections,
    initialProviderId: thread.providerId,
    initialModel:
      modelFallback?.fallbackModel ?? defaultExecutionOptions?.model,
    initialServiceTier: defaultExecutionOptions?.serviceTier,
    initialReasoningLevel: defaultExecutionOptions?.reasoningLevel,
    initialPermissionMode: defaultExecutionOptions?.permissionMode,
    initialEnvironmentSelectionValue: thread.environmentId ?? undefined,
  });
  const isPermissionSnapshot = permissionPolicy === "snapshot";
  const permissionMode = isPermissionSnapshot
    ? (defaultExecutionOptions?.permissionMode ?? selectedPermissionMode)
    : selectedPermissionMode;
  const setPermissionMode = isPermissionSnapshot
    ? ignorePermissionModeChange
    : setSelectedPermissionMode;
  const fallbackIdentity = modelFallback
    ? `${thread.id}:${modelFallback.sourceSeq}`
    : null;
  const [overriddenFallbackIdentity, setOverriddenFallbackIdentity] = useState<
    string | null
  >(null);
  const isFallbackModelActive =
    !isHandoffSelection &&
    selectedProviderId === thread.providerId &&
    modelFallback !== null &&
    overriddenFallbackIdentity !== fallbackIdentity;
  const effectiveSelectedModel = isFallbackModelActive
    ? modelFallback.fallbackModel
    : (activeModel?.model ?? selectedModel);
  const nextChatGPT = useNextChatGPT(thread.id);
  useEffect(() => {
    if (thread.providerId !== "codex" || teamMode)
      stageChatGPT(thread.id, null);
  }, [thread.id, thread.providerId, teamMode]);
  const handleModelChange = useCallback(
    (model: string) => {
      stageChatGPT(thread.id, null);
      if (fallbackIdentity !== null) {
        setOverriddenFallbackIdentity(fallbackIdentity);
      }
      setSelectedModel(model);
    },
    [fallbackIdentity, setSelectedModel, thread.id],
  );
  const sourceThreadDisplayTitle = getThreadDisplayTitle({
    id: thread.id,
    title: thread.title,
    titleFallback: thread.titleFallback,
  });
  const handoffSeed = useMemo<ThreadHandoffCreateSeed>(
    () => ({
      environmentId: thread.environmentId,
      projectId: thread.projectId,
      sourceThreadId: thread.id,
      sourceThreadTitle: sourceThreadDisplayTitle,
    }),
    [
      sourceThreadDisplayTitle,
      thread.environmentId,
      thread.id,
      thread.projectId,
    ],
  );
  const beginHandoff = useCallback(
    (baseDraft?: PromptDraftState) => {
      setHandoffSourceSelection((current) =>
        current?.threadId === thread.id
          ? current
          : {
              threadId: thread.id,
              execution: {
                providerId: thread.providerId,
                model: effectiveSelectedModel,
                reasoningLevel,
              },
              serviceTier,
              permissionMode,
              overriddenFallbackIdentity,
            },
      );
      const currentDraft = promptDraft.getCurrent();
      const seededDraft = buildThreadHandoffFollowUpDraft(
        handoffSeed,
        baseDraft ?? currentDraft,
      );
      if (seededDraft !== currentDraft) {
        promptDraft.setDraft(seededDraft);
      }
    },
    [
      effectiveSelectedModel,
      handoffSeed,
      overriddenFallbackIdentity,
      permissionMode,
      promptDraft,
      reasoningLevel,
      serviceTier,
      thread.id,
      thread.providerId,
    ],
  );
  const exitHandoff = useCallback(() => {
    if (handoffSourceSelection?.threadId !== thread.id) return;
    setProviderModelReasoning(handoffSourceSelection.execution);
    setServiceTier(handoffSourceSelection.serviceTier);
    setPermissionMode(handoffSourceSelection.permissionMode);
    setOverriddenFallbackIdentity(
      handoffSourceSelection.overriddenFallbackIdentity,
    );
    setHandoffSourceSelection(null);
    const restoredDraft = stripThreadHandoffPrefix(
      handoffSeed,
      promptDraft.getCurrent(),
    );
    if (restoredDraft !== null) {
      promptDraft.setDraft(restoredDraft);
    }
  }, [
    handoffSeed,
    handoffSourceSelection,
    promptDraft,
    setPermissionMode,
    setProviderModelReasoning,
    setServiceTier,
    thread.id,
  ]);
  const handleProviderChange = useCallback(
    (providerId: string) => {
      if (providerId === selectedProviderId) {
        return;
      }
      if (fallbackIdentity !== null) {
        setOverriddenFallbackIdentity(fallbackIdentity);
      }
      beginHandoff();
      setSelectedProviderId(providerId);
    },
    [fallbackIdentity, selectedProviderId, setSelectedProviderId, beginHandoff],
  );
  const handleHandoffSelect = useCallback(
    (selection: ModelReasoningPickerSelection) => {
      if (fallbackIdentity !== null) {
        setOverriddenFallbackIdentity(fallbackIdentity);
      }
      beginHandoff();
      setProviderModelReasoning(selection);
    },
    [beginHandoff, fallbackIdentity, setProviderModelReasoning],
  );
  const [providerSwitchRequest, setProviderSwitchRequest] = useState<{
    threadId: string;
    selection: ModelReasoningPickerSelection;
  } | null>(null);
  const [isProviderSwitchOpen, setProviderSwitchOpen] = useState(false);
  const canQueueChatGPT =
    thread.providerId === "codex" &&
    !teamMode &&
    !destinationBlocked &&
    thread.environmentId !== null &&
    thread.archivedAt === null &&
    (thread.status === "active" ||
      thread.status === "starting" ||
      queuedMessageCount > 0 ||
      !!nextChatGPT);
  const requestProviderSwitch = useCallback(
    (selection: ModelReasoningPickerSelection) => {
      if (canQueueChatGPT && selection.providerId === "chatgpt") {
        stageChatGPT(thread.id, selection.model);
        setOneShot(null);
        return;
      }
      setProviderSwitchRequest({ threadId: thread.id, selection });
      setProviderSwitchOpen(true);
    },
    [thread.id, canQueueChatGPT],
  );
  const {
    getCurrent: getCurrentPromptDraft,
    setDraft: setPromptDraft,
    subscribe: subscribePromptDraft,
  } = promptDraft;
  useEffect(() => {
    if (isHandoffSelection) {
      return;
    }
    const restoredDraft = stripThreadHandoffPrefix(
      handoffSeed,
      getCurrentPromptDraft(),
    );
    if (restoredDraft !== null) {
      setPromptDraft(restoredDraft);
    }
  }, [getCurrentPromptDraft, handoffSeed, isHandoffSelection, setPromptDraft]);
  const hasSentMessageEdit = sentMessageEdit !== undefined;
  const [handoffExitSelection, setHandoffExitSelection] =
    useState<typeof handoffSourceSelection>(null);
  if (
    sentMessageEdit !== undefined &&
    handoffSourceSelection?.threadId === thread.id
  ) {
    setOverriddenFallbackIdentity(
      handoffSourceSelection.overriddenFallbackIdentity,
    );
    setHandoffExitSelection(handoffSourceSelection);
    setHandoffSourceSelection(null);
  }
  const restoreHandoffSourceSelection = useEffectEvent(
    (selection: NonNullable<typeof handoffSourceSelection>) => {
      setProviderModelReasoning(selection.execution);
      setServiceTier(selection.serviceTier);
      setPermissionMode(selection.permissionMode);
    },
  );
  useEffect(() => {
    if (handoffExitSelection !== null) {
      restoreHandoffSourceSelection(handoffExitSelection);
    }
  }, [handoffExitSelection]);
  const isCreatingHandoffThreadRef = useRef(false);
  useEffect(() => {
    if (!isHandoffSelection) {
      return;
    }
    const observed = { draft: getCurrentPromptDraft() };
    return subscribePromptDraft(() => {
      const priorDraft = observed.draft;
      const nextDraft = getCurrentPromptDraft();
      observed.draft = nextDraft;
      if (isCreatingHandoffThreadRef.current) {
        return;
      }
      const cancelledDraft = threadHandoffDraftAfterSourceRemoved(
        handoffSeed,
        priorDraft,
        nextDraft,
      );
      if (cancelledDraft === null) {
        return;
      }
      if (cancelledDraft !== nextDraft) {
        setPromptDraft(cancelledDraft);
      }
      exitHandoff();
    });
  }, [
    exitHandoff,
    getCurrentPromptDraft,
    handoffSeed,
    isHandoffSelection,
    setPromptDraft,
    subscribePromptDraft,
  ]);
  const handoffCommands = useMemo(
    () =>
      teamMode || isHandoffSelection || hasSentMessageEdit
        ? []
        : [THREAD_HANDOFF_COMMAND_SUGGESTION],
    [teamMode, hasSentMessageEdit, isHandoffSelection],
  );
  const startHandoffFromCommand = useCallback(
    (draft: PromptDraftState) => {
      if (teamMode || isHandoffSelection) {
        return false;
      }
      const followUpDraft = stripLeadingThreadHandoffCommand(draft);
      if (followUpDraft === null) {
        return false;
      }
      beginHandoff(followUpDraft);
      return true;
    },
    [beginHandoff, isHandoffSelection, teamMode],
  );
  const { typeaheadConfig, promptActions } = useComposerTypeahead({
    projectId: thread.projectId,
    mentionsProjectId: projectId,
    providerId: selectedProviderId,
    commandScope: isHandoffSelection ? "new-thread" : "thread",
    environmentId: thread.environmentId,
    currentThreadId: thread.id,
    selectedProviderComposerActions,
    threadProviderCommands:
      selectedProviderId === thread.providerId ? providerCommands : null,
    builtinCommands: handoffCommands,
    resolveMentionLink,
  });
  const {
    typeaheadConfig: inlineTypeaheadConfig,
    promptActions: inlinePromptActions,
  } = useComposerTypeahead({
    projectId: thread.projectId,
    mentionsProjectId: projectId,
    providerId: thread.providerId,
    environmentId: thread.environmentId,
    currentThreadId: thread.id,
    selectedProviderComposerActions: providers.find(
      (provider) => provider.id === thread.providerId,
    )?.composerActions,
    threadProviderCommands: providerCommands,
    resolveMentionLink,
  });
  const {
    typeaheadConfig: queuedTypeaheadConfig,
    promptActions: queuedPromptActions,
  } = useComposerTypeahead({
    projectId: thread.projectId,
    mentionsProjectId: projectId,
    providerId: inlineProviderId,
    environmentId: thread.environmentId,
    currentThreadId: thread.id,
    selectedProviderComposerActions: providers.find(
      (provider) => provider.id === inlineProviderId,
    )?.composerActions,
    threadProviderCommands: inlineExecutionReadOnly ? null : providerCommands,
    resolveMentionLink,
  });
  const runtimeDisplayStatus = thread.runtime.displayStatus;
  const compactionOfferAt = contextWindowUsage?.compactionOfferAt;
  const compactionOfferDue = useTimeHasPassed(
    compactionOfferAt === undefined ? null : Date.parse(compactionOfferAt),
  );
  const [fullHistoryThreadId, setFullHistoryThreadId] = useState<string | null>(
    null,
  );
  const compactBeforeSendTokens =
    compactionOfferDue &&
    contextWindowUsage &&
    canCompactBeforeSend(runtimeDisplayStatus)
      ? contextWindowUsage.usedTokens
      : null;
  const compactFirst =
    compactBeforeSendTokens !== null && fullHistoryThreadId !== thread.id;
  const shouldSteerWhenReady =
    runtimeDisplayStatus === "provisioning" ||
    runtimeDisplayStatus === "starting";
  const isStopRequested =
    thread.status === "stopping" ||
    (stopThread.isPending && stopThread.variables === thread.id);
  const orderedPendingInteractions =
    orderPendingInteractions(pendingInteractions);
  const hasPendingInteraction = orderedPendingInteractions.length > 0;
  const shouldHideComposer =
    environmentGoneStatus !== null || thread.archivedAt !== null;
  const {
    processingQueuedMessage: displayedProcessingQueuedMessage,
    queuedMessageActionPending,
    isUpdateQueuedMessagePending,
    sendQueuedMessageById,
    handleSaveInlineQueuedMessage,
    handleChangeQueuedMessageSendTime,
    handleDeleteQueuedMessage,
    handleReorderQueuedMessage,
    handleSetQueuedMessageGroupBoundary,
  } = useQueuedMessageActions({
    threadId: thread.id,
    queuedMessages,
    sendProcessingPersistence: "until-left-queue",
    onSendSuccess: () => setInlineAttachmentError(null),
    onSaveSuccess: () => setInlineAttachmentError(null),
    inlineEditingQueuedMessage,
    dismissInlineQueuedMessageEditor,
    abandonInlineQueuedMessageEdit,
    activeComposerDraftInput: inlineComposerDraftInput,
  });
  const isQueueMutationPending =
    (sendMessage.isPending &&
      shouldQueueFollowUpMessage(runtimeDisplayStatus)) ||
    queuedMessageActionPending ||
    isFollowUpShortcutSending;
  const isFollowUpSubmitting =
    isDraftSubmitting ||
    sendMessage.isPending ||
    createThread.isPending ||
    isFollowUpShortcutSending;
  const handleStopThread = useCallback(() => {
    const active = destination?.activeTeamLaunch;
    if (active != null) {
      stopThread.mutate({
        threadId: thread.id,
        team: {
          launchId: active.launchId,
          requestId: active.requestId,
          requestGeneration: active.requestGeneration,
        },
      });
    } else {
      stopThread.mutate(thread.id);
    }
  }, [destination?.activeTeamLaunch, stopThread, thread.id]);
  const { mutateAsync: cancelThreadPlanAsync } = cancelThreadPlan;
  const handleExitPlanMode = useCallback(async () => {
    await cancelThreadPlanAsync(thread.id);
  }, [cancelThreadPlanAsync, thread.id]);
  const submitMode = useMemo<FollowUpSubmitMode>(() => {
    if (destinationBlocked)
      return {
        kind: "blocked",
        reason: destinationQuery.isPending
          ? "loading-execution-options"
          : "unavailable",
      };
    if (teamMode) {
      if (isStopRequested) return { kind: "queue-while-stopping" };
      if (hasPendingInteraction)
        return { kind: "blocked", reason: "pending-interaction" };
      return { kind: "ready" };
    }
    if (isHandoffSelection && !isStopRequested) {
      if (effectiveSelectedModel.length > 0) {
        return { kind: "ready" };
      }
      return {
        kind: "blocked",
        reason: modelLoadFailed ? "unavailable" : "loading-execution-options",
      };
    }
    return buildFollowUpSubmitMode({
      hasPendingInteraction,
      isDefaultExecutionOptionsLoading,
      isStopRequested,
      onStop: handleStopThread,
      runtimeDisplayStatus,
    });
  }, [
    destinationBlocked,
    destinationQuery.isPending,
    teamMode,
    effectiveSelectedModel,
    handleStopThread,
    hasPendingInteraction,
    isDefaultExecutionOptionsLoading,
    isHandoffSelection,
    modelLoadFailed,
    isStopRequested,
    runtimeDisplayStatus,
  ]);
  const promptPlaceholder = getFollowUpPromptPlaceholder(
    isStopRequested ? "stopping" : runtimeDisplayStatus,
  );
  const compactPromptPlaceholder = getCompactFollowUpPromptPlaceholder(
    isStopRequested ? "stopping" : runtimeDisplayStatus,
  );
  const providerIds = useMemo(
    () => providerOptions.map((option) => option.value),
    [providerOptions],
  );
  const selectionState =
    useCommittedComposerState<ThreadComposerSelectionState>((version) => ({
      version,
      isSettled: (teamMode || modelCatalogIsSettled) && !destinationBlocked,
      selectedProviderId,
      selectedThreadModel: effectiveSelectedModel,
      reasoningLevel,
      serviceTier,
      supportsServiceTier,
      permissionMode,
      providerIds,
      isHandoffSelection,
      changeProvider: handleProviderChange,
      changeModel: handleModelChange,
      handoffSelect: handleHandoffSelect,
      changeReasoning: setReasoningLevel,
      changeServiceTier: setServiceTier,
      changePermissionMode: setPermissionMode,
    }));
  const composerSelection = useMemo(
    () =>
      readExecutionSelection({
        selectedProviderId,
        selectedThreadModel: effectiveSelectedModel,
        reasoningLevel,
        serviceTier,
        supportsServiceTier,
        permissionMode,
      }),
    [
      effectiveSelectedModel,
      permissionMode,
      reasoningLevel,
      selectedProviderId,
      serviceTier,
      supportsServiceTier,
    ],
  );
  const { getSelection, subscribeSelection } = useComposerHostSelection(
    promptDraft.storageKey,
    composerSelection,
  );
  const pendingSelectionRef = useRef<Promise<unknown>>(Promise.resolve());
  const applySelection = useCallback(
    (selection: ExperimentalComposerSelection) =>
      applyThreadComposerSelection(selectionState, selection),
    [selectionState],
  );
  const setSelection = useCallback(
    (selection: ExperimentalComposerSelection) => {
      const run = pendingSelectionRef.current.then(
        () => applySelection(selection),
        () => applySelection(selection),
      );
      pendingSelectionRef.current = run;
      return run;
    },
    [applySelection],
  );
  const normalPluginComposerHost = useMemo<PluginComposerHost>(
    () => ({
      scope: { kind: "thread", threadId: thread.id },
      textEffectKey: promptDraft.storageKey,
      getCurrent: promptDraft.getCurrent,
      subscribeDraft: promptDraft.subscribe,
      getSelection,
      subscribeSelection,
      setDraft: promptDraft.setDraft,
      focus: focusBottomPluginComposer,
      sendsOnEnter: true,
      setSelection,
    }),
    [
      focusBottomPluginComposer,
      getSelection,
      promptDraft.getCurrent,
      promptDraft.setDraft,
      promptDraft.storageKey,
      promptDraft.subscribe,
      setSelection,
      subscribeSelection,
      thread.id,
    ],
  );

  const restoreHistoryDraft = useCallback(
    (draft: PromptDraftState) =>
      createCoreComposerActions(normalPluginComposerHost).restoreDraft(draft),
    [normalPluginComposerHost],
  );

  const canSubmitModifierShortcut =
    !shouldHideComposer &&
    canSubmitFollowUpShortcut({
      hasPromptDraftInput,
      isFollowUpSubmitting,
      isQueueMutationPending,
      queuedMessageCount: queuedMessages.length,
      runtimeDisplayStatus,
      submitModeKind: submitMode.kind,
    });
  const autoControl = useCodexAuto(
    thread.projectId,
    thread.id,
    codexAutoUiEnabled &&
      !teamMode &&
      selectedProviderId === "codex" &&
      thread.providerId === "codex",
  );
  const [oneShot, setOneShot] = useState<{
    threadId: string;
    decision: AutoDecision;
  } | null>(null);
  const once =
    autoControl && oneShot?.threadId === thread.id ? oneShot.decision : null;
  const applyAutoAction = useEffectEvent((event: Event) => {
    const detail = (
      event as CustomEvent<{
        threadId: string;
        decision: AutoDecision;
        once: boolean;
      }>
    ).detail;
    if (!autoControl || detail?.threadId !== thread.id) return;
    const { decision } = detail;
    if (
      ![...modelOptions, ...(moreModelOptions ?? [])].some(
        (option) => option.value === decision.model,
      )
    ) {
      setBottomAttachmentError(
        autoLanguage === "ru"
          ? "Модель недоступна в этом чате."
          : "Model unavailable in this chat.",
      );
      return;
    }
    if (detail.once) {
      setOneShot(detail);
      return;
    }
    setOneShot(null);
    autoControl.choose();
    handleModelChange(decision.model);
    setReasoningLevel(decision.reasoningLevel);
    setServiceTier(DEFAULT_SERVICE_TIER);
  });
  useEffect(() => {
    const listener = (e: Event) => applyAutoAction(e);
    window.addEventListener(autoAction, listener);
    return () => window.removeEventListener(autoAction, listener);
  }, []);
  const followUpExecutionSelection = useMemo<FollowUpExecutionSelection>(() => {
    if (teamMode) return null;
    if (!hasConcreteDefaultExecutionOptions) {
      return autoControl?.strategy
        ? { modelSelection: { mode: "auto", strategy: autoControl.strategy } }
        : null;
    }
    if (once)
      return {
        modelSelection: { mode: "once" },
        model: once.model,
        reasoningLevel: once.reasoningLevel,
        supportsServiceTier: true,
        serviceTier: DEFAULT_SERVICE_TIER,
        permissionMode,
        executionInputSources: {
          ...executionInputSources,
          model: "explicit",
          reasoningLevel: "explicit",
          serviceTier: "explicit",
        },
      };
    return {
      ...(autoControl?.strategy
        ? {
            modelSelection: {
              mode: "auto" as const,
              strategy: autoControl.strategy,
            },
          }
        : {}),
      model: effectiveSelectedModel,
      supportsServiceTier,
      serviceTier,
      reasoningLevel,
      permissionMode,
      executionInputSources,
    };
  }, [
    autoControl,
    once,
    effectiveSelectedModel,
    executionInputSources,
    hasConcreteDefaultExecutionOptions,
    teamMode,
    permissionMode,
    reasoningLevel,
    serviceTier,
    supportsServiceTier,
  ]);

  const createHandoffThread = useCallback(
    async (
      submittedDraft: PromptDraftState,
      sendAt?: number,
      pluginSubmission?: SendMessageRequest["pluginSubmission"],
    ) => {
      const baseRequest = buildThreadHandoffCreateRequest({
        execution: {
          providerId: selectedProviderId,
          model: effectiveSelectedModel,
          reasoningLevel,
          serviceTier,
          supportsServiceTier,
          permissionMode,
        },
        draft: submittedDraft,
        seed: handoffSeed,
        ...(sendAt === undefined ? {} : { sendAt }),
      });
      if (baseRequest === null) {
        return false;
      }
      const request = {
        ...baseRequest,
        ...(pluginSubmission === undefined ? {} : { pluginSubmission }),
      };
      await runWhileCreatingHandoffThread(
        isCreatingHandoffThreadRef,
        async () => {
          setBottomAttachmentError(null);
          const created = await sendPromptDraft(
            promptDraft,
            submittedDraft,
            async () =>
              createThread.mutateAsync(await identifyRequest(request)),
          );
          navigate(
            getThreadRoutePath({
              projectId: created.projectId,
              threadId: created.id,
            }),
          );
        },
      );
      return true;
    },
    [
      createThread,
      identifyRequest,
      queueForAccount,
      effectiveSelectedModel,
      handoffSeed,
      navigate,
      permissionMode,
      promptDraft,
      reasoningLevel,
      selectedProviderId,
      serviceTier,
      setBottomAttachmentError,
      supportsServiceTier,
    ],
  );

  const submitFollowUpDraft = useCallback(
    async ({ sendAt, pluginSubmission }: ComposerSubmitExtras = {}) => {
      if (destinationBlocked)
        throw new Error(t("Chat destination is unavailable."));
      const submittedDraft = promptDraft.getCurrent();
      if (startHandoffFromCommand(submittedDraft)) {
        return;
      }
      const submittedInput = promptDraftToInput(submittedDraft);
      if (isHandoffSelection) {
        if (effectiveSelectedModel.length === 0) {
          throw new Error("The selected model is still loading.");
        }
        let created = false;
        try {
          created = await createHandoffThread(
            submittedDraft,
            sendAt,
            pluginSubmission,
          );
        } catch (submitError) {
          throw new Error(
            getMutationErrorMessage({
              error: submitError,
              fallbackMessage: "Failed to create thread",
              lifecycleOperation: "create_thread",
            }),
          );
        }
        if (!created) {
          throw new Error("Type a message before submitting it.");
        }
        return;
      }
      const isQueuingMessage =
        shouldQueueFollowUpMessage(runtimeDisplayStatus) &&
        sendAt === undefined &&
        pluginSubmission === undefined;
      if (submittedInput.length === 0) {
        throw new Error("Type a message before submitting it.");
      }
      if (!isQueuingMessage && isDefaultExecutionOptionsLoading) {
        throw new Error("This thread's model options are still loading.");
      }

      setBottomAttachmentError(null);

      const compactRequestFirst =
        !teamMode && compactFirst && sendAt === undefined;
      const sendAtFields = sendAt === undefined ? {} : { sendAt };
      const pluginSubmissionFields =
        pluginSubmission === undefined ? {} : { pluginSubmission };
      const failureMessage = isQueuingMessage
        ? "Failed to queue message"
        : "Failed to send message";
      const failureLifecycleOperation = isQueuingMessage
        ? "queue_message"
        : "send_message";
      try {
        await sendPromptDraft(promptDraft, submittedDraft, async () => {
          const request = buildAutoFollowUpRequest({
            compactFirst: compactRequestFirst,
            threadId: thread.id,
            input: submittedInput,
            execution: followUpExecutionSelection,
          });
          if (request) {
            await submitFollowUp(
              { ...request, ...sendAtFields, ...pluginSubmissionFields },
              identifyRequest,
              sendMessage,
              queueForAccount,
            );
            if (request.modelSelection?.mode === "once")
              setOneShot((current) =>
                current?.decision === once ? null : current,
              );
            if (!isQueuingMessage) {
              setFullHistoryThreadId(null);
            }
          }
        });
      } catch (nextError) {
        throw reportMutationError({
          error: nextError,
          fallbackMessage: failureMessage,
          lifecycleOperation: failureLifecycleOperation,
        });
      }
    },
    [
      compactFirst,
      createHandoffThread,
      identifyRequest,
      queueForAccount,
      effectiveSelectedModel,
      destinationBlocked,
      teamMode,
      t,
      followUpExecutionSelection,
      once,
      isDefaultExecutionOptionsLoading,
      isHandoffSelection,
      promptDraft,
      sendMessage,
      setBottomAttachmentError,
      startHandoffFromCommand,
      thread.id,
      runtimeDisplayStatus,
    ],
  );
  const handleSend = useCallback(
    (extras: ComposerSubmitExtras = {}) =>
      submitDraft(() => submitFollowUpDraft(extras)),
    [submitDraft, submitFollowUpDraft],
  );
  const handleModifierSubmit = useCallback(
    async ({ sendAt, pluginSubmission }: ComposerSubmitExtras = {}) => {
      if (!canSubmitModifierShortcut) {
        throw new Error("There is nothing to send right now.");
      }

      const submittedDraft = promptDraft.getCurrent();
      if (startHandoffFromCommand(submittedDraft)) {
        return;
      }
      const submittedInput = promptDraftToInput(submittedDraft);
      const shortcutRequest = buildFollowUpShortcutRequest({
        execution: followUpExecutionSelection,
        input: submittedInput,
        queuedMessages: queuedMessagesRef.current,
        threadId: thread.id,
      });
      if (!shortcutRequest) {
        throw new Error("There is nothing to send right now.");
      }

      if (shortcutRequest.kind === "draft") {
        const sendAtFields = sendAt === undefined ? {} : { sendAt };
        const pluginSubmissionFields =
          pluginSubmission === undefined ? {} : { pluginSubmission };
        await submitDraft(async () => {
          setBottomAttachmentError(null);
          await runWhileFollowUpShortcutSending(
            setIsFollowUpShortcutSending,
            async () => {
              const isOneShot =
                shortcutRequest.request.modelSelection?.mode === "once";
              try {
                await sendPromptDraft(promptDraft, submittedDraft, async () =>
                  submitFollowUp(
                    {
                      ...shortcutRequest.request,
                      ...sendAtFields,
                      ...pluginSubmissionFields,
                    },
                    identifyRequest,
                    sendMessage,
                    queueForAccount,
                  ),
                );
                if (isOneShot)
                  setOneShot((current) =>
                    current?.decision === once ? null : current,
                  );
              } catch (nextError) {
                throw reportMutationError({
                  error: nextError,
                  fallbackMessage: "Failed to send message",
                  lifecycleOperation: "send_message",
                });
              }
            },
          );
        });
        return;
      }

      if (sendAt !== undefined || pluginSubmission !== undefined) {
        throw new Error(
          "There is no new message to schedule or attach data to.",
        );
      }
      const queuedMessageId = shortcutRequest.request.queuedMessageId;
      if (queuedMessagesRef.current[0]?.id !== queuedMessageId) {
        throw new Error("The next queued message changed.");
      }

      await runWhileFollowUpShortcutSending(
        setIsFollowUpShortcutSending,
        async () => {
          await sendQueuedMessageById({
            guard: "current-head",
            messageId: queuedMessageId,
            mode: shortcutRequest.request.mode,
          });
        },
      );
    },
    [
      canSubmitModifierShortcut,
      identifyRequest,
      queueForAccount,
      followUpExecutionSelection,
      once,
      promptDraft,
      queuedMessagesRef,
      sendMessage,
      sendQueuedMessageById,
      setBottomAttachmentError,
      startHandoffFromCommand,
      submitDraft,
      thread.id,
    ],
  );

  const handleSendQueuedMessage = useCallback(
    (messageId: string) => {
      sendQueuedMessageById({
        guard: "exists",
        messageId,
        mode: shouldSteerWhenReady ? "steer" : "auto",
      }).catch(ignoreReportedSubmitError);
    },
    [sendQueuedMessageById, shouldSteerWhenReady],
  );

  const bottomFocusEndKey = `${composerFocusRequestKey}:${bottomPluginFocusNonce}`;

  const handleToggleBannerSegment = useCallback((key: string) => {
    setExpandedBannerSegment((previous) => (previous === key ? null : key));
  }, []);
  const isUnarchiveCurrentThreadPending =
    unarchiveThread.isPending && unarchiveThread.variables?.id === thread.id;
  const handleUnarchiveCurrentThread = useCallback(() => {
    unarchiveThread.mutate({ id: thread.id });
  }, [thread.id, unarchiveThread]);
  const isRestoreCurrentEnvironmentPending =
    restoreThreadEnvironment.isPending &&
    restoreThreadEnvironment.variables?.id === thread.id;
  const handleRestoreCurrentEnvironment = useCallback(() => {
    restoreThreadEnvironment.mutate({ id: thread.id });
  }, [restoreThreadEnvironment, thread.id]);
  const bottomAttachmentsConfig = useMemo(
    () => ({
      projectId,
      isAttaching: isAttachingBottomFiles,
      pendingUploads: bottomPendingUploads,
      error: bottomAttachmentError,
      onAttachFiles: handleAttachBottomFiles,
      onUpdate: promptDraft.updateAttachments,
    }),
    [
      bottomAttachmentError,
      handleAttachBottomFiles,
      isAttachingBottomFiles,
      bottomPendingUploads,
      projectId,
      promptDraft.updateAttachments,
    ],
  );
  const handleInlineComposerSubmit = useCallback(() => {
    void handleSaveInlineQueuedMessage();
  }, [handleSaveInlineQueuedMessage]);

  const bottomComposerConfig = useMemo<FollowUpComposerProps>(
    () => ({
      history: {
        entries: promptHistoryDrafts,
        onSelectEntry: restoreHistoryDraft,
        resetKey: thread.id,
      },
      isFollowUpSubmitting,
      draft: normalPluginComposerHost,
      onModifierSubmit: handleModifierSubmit,
      onSubmit: handleSend,
      ...(isHandoffSelection
        ? {
            submitLabel: "New thread",
            submitIcon: "MessageSquarePlus",
            submitTitle: "Create new thread (Enter)",
          }
        : {}),
      compactPromptPlaceholder,
      promptPlaceholder,
      canModifierSubmit: canSubmitModifierShortcut,
      steerActiveThreadOnEnter,
      submitMode,
      threadRuntimeDisplayStatus: runtimeDisplayStatus,
    }),
    [
      canSubmitModifierShortcut,
      compactPromptPlaceholder,
      handleModifierSubmit,
      handleSend,
      isFollowUpSubmitting,
      isHandoffSelection,
      normalPluginComposerHost,
      promptHistoryDrafts,
      promptPlaceholder,
      restoreHistoryDraft,
      runtimeDisplayStatus,
      steerActiveThreadOnEnter,
      submitMode,
      thread.id,
    ],
  );
  const sentMessageEditInput = useMemo(
    () => (sentMessageEdit ? promptDraftToInput(sentMessageEdit.draft) : []),
    [sentMessageEdit],
  );
  const canSubmitSentMessageEdit =
    sentMessageEdit !== undefined &&
    sentMessageEditInput.length > 0 &&
    submitMode.kind === "ready" &&
    !shouldHideComposer &&
    !isDefaultExecutionOptionsLoading &&
    !isAttachingSentMessageFiles &&
    !isFollowUpSubmitting &&
    !isQueueMutationPending &&
    !sentMessageEdit.isSubmitting;
  const sentMessageEditSubmitMode = useMemo<FollowUpSubmitMode>(
    () =>
      canSubmitSentMessageEdit || sentMessageEditInput.length === 0
        ? { kind: "ready" }
        : submitMode.kind === "blocked"
          ? submitMode
          : { kind: "blocked", reason: "unavailable" },
    [canSubmitSentMessageEdit, sentMessageEditInput.length, submitMode],
  );
  const handleSentMessageEditSubmit = useCallback(() => {
    if (!sentMessageEdit || !canSubmitSentMessageEdit) {
      return;
    }
    sentMessageEdit.onSubmit({
      execution: followUpExecutionSelection,
      input: sentMessageEditInput,
    });
  }, [
    canSubmitSentMessageEdit,
    followUpExecutionSelection,
    sentMessageEdit,
    sentMessageEditInput,
  ]);
  const bottomExecutionConfig = useMemo(
    () => ({
      teamDestination: teamDestinationLabel,
      teamStop:
        destination?.activeTeamLaunch == null
          ? undefined
          : { onStop: handleStopThread, disabled: stopThread.isPending },
      providerRouting:
        thread.environmentId === null
          ? executionOptionsRouting
          : { environmentId: thread.environmentId },
      provider: {
        options: providerOptions,
        selectedId: selectedProviderId,
        onChange: handleProviderChange,
        hasMultiple: hasMultipleProviders,
      },
      model: {
        autoControl,
        active: effectiveSelectedModel
          ? { model: effectiveSelectedModel }
          : null,
        selected: selectedModel,
        options: modelOptions,
        moreOptions: moreModelOptions,
        isLoading: isLoadingModels,
        loadFailed: modelLoadFailed,
        loadError: modelLoadError,
        onChange: handleModelChange,
      },
      serviceTier: {
        value: serviceTier,
        onChange: setServiceTier,
        supported: supportsServiceTier,
        supportByProvider: serviceTierSupportByProvider,
        options: serviceTierOptions,
      },
      reasoning: {
        value: reasoningLevel,
        options: reasoningOptions,
        isLoading: isLoadingReasoning,
        onChange: setReasoningLevel,
      },
      handoff: {
        sourceProviderId: thread.providerId,
        active: isHandoffSelection,
        onStart: () => beginHandoff(),
        onExit: exitHandoff,
        onSelect: handleHandoffSelect,
      },
      providerSwitch: {
        ...(canQueueChatGPT ? { queueProviderId: "chatgpt" } : {}),
        disabled:
          thread.environmentId === null ||
          thread.archivedAt !== null ||
          (thread.status !== "idle" && thread.status !== "error"),
        onSelect: requestProviderSwitch,
      },
      ...(isHandoffSelection || pickerSessionOptionSections.length === 0
        ? {}
        : {
            agentOptions: {
              sections: pickerSessionOptionSections,
              onChange: sessionOptionChoices.choose,
            },
          }),
    }),
    [
      teamDestinationLabel,
      destination?.activeTeamLaunch,
      handleStopThread,
      stopThread.isPending,
      pickerSessionOptionSections,
      sessionOptionChoices.choose,
      effectiveSelectedModel,
      executionOptionsRouting,
      hasMultipleProviders,
      handleHandoffSelect,
      requestProviderSwitch,
      canQueueChatGPT,
      beginHandoff,
      isHandoffSelection,
      exitHandoff,
      handleModelChange,
      handleProviderChange,
      isLoadingModels,
      modelLoadFailed,
      modelLoadError,
      modelOptions,
      moreModelOptions,
      providerOptions,
      reasoningLevel,
      reasoningOptions,
      isLoadingReasoning,
      autoControl,
      selectedModel,
      selectedProviderId,
      serviceTier,
      serviceTierSupportByProvider,
      setReasoningLevel,
      setServiceTier,
      supportsServiceTier,
      serviceTierOptions,
      thread.environmentId,
      thread.archivedAt,
      thread.status,
      thread.providerId,
    ],
  );
  const compactExecutionConfig = useMemo(() => {
    const {
      handoff: _handoff,
      teamStop: _teamStop,
      providerSwitch: _providerSwitch,
      provider: { onChange: _onProviderChange, ...lockedProvider },
      ...lockedExecution
    } = bottomExecutionConfig;
    return {
      ...lockedExecution,
      provider: { ...lockedProvider, selectedId: thread.providerId },
    };
  }, [bottomExecutionConfig, thread.providerId]);
  const inlineExecutionConfig = useMemo(() => {
    if (!inlineEditingQueuedMessage) return null;
    return {
      ...compactExecutionConfig,
      teamDestination:
        queuedMessages.find(
          (message) =>
            message.id === inlineEditingQueuedMessage.queuedMessageId,
        )?.targetKind === "team"
          ? t("Queued team request")
          : undefined,
      provider: {
        ...compactExecutionConfig.provider,
        selectedId: inlineProviderId,
      },
      model: {
        ...compactExecutionConfig.model,
        autoControl: undefined,
        active: { model: inlineEditingQueuedMessage.model },
        selected: inlineEditingQueuedMessage.model,
        onChange: (model: string) =>
          updateInlineQueuedMessage((current) =>
            current
              ? {
                  ...current,
                  model,
                  reasoningLevel: resolveReasoningForModel(
                    model,
                    current.reasoningLevel,
                  ).reasoningLevel,
                }
              : current,
          ),
      },
      serviceTier: {
        ...compactExecutionConfig.serviceTier,
        value: inlineEditingQueuedMessage.serviceTier,
        onChange: (serviceTier: ServiceTier | undefined) =>
          updateInlineQueuedMessage((current) =>
            current
              ? { ...current, serviceTier: serviceTier ?? DEFAULT_SERVICE_TIER }
              : current,
          ),
      },
      reasoning: {
        ...compactExecutionConfig.reasoning,
        value: inlineEditingQueuedMessage.reasoningLevel,
        options: resolveReasoningForModel(
          inlineEditingQueuedMessage.model,
          inlineEditingQueuedMessage.reasoningLevel,
        ).reasoningOptions,
        isLoading: false,
        onChange: (reasoningLevel: ReasoningLevel) =>
          updateInlineQueuedMessage((current) =>
            current ? { ...current, reasoningLevel } : current,
          ),
      },
    };
  }, [
    compactExecutionConfig,
    t,
    queuedMessages,
    inlineEditingQueuedMessage,
    inlineProviderId,
    resolveReasoningForModel,
    updateInlineQueuedMessage,
  ]);

  const bottomPermissionConfig = useMemo(
    () => ({
      value: hasConcreteDefaultExecutionOptions ? permissionMode : undefined,
      options: hasConcreteDefaultExecutionOptions ? permissionModeOptions : [],
      onChange: setPermissionMode,
      supported:
        hasConcreteDefaultExecutionOptions && supportsPermissionModeSelection,
    }),
    [
      hasConcreteDefaultExecutionOptions,
      permissionMode,
      permissionModeOptions,
      setPermissionMode,
      supportsPermissionModeSelection,
    ],
  );
  const inlinePermissionConfig = useMemo(
    () =>
      inlineEditingQueuedMessage
        ? {
            ...bottomPermissionConfig,
            value: inlineEditingQueuedMessage.permissionMode,
            onChange: isPermissionSnapshot
              ? ignorePermissionModeChange
              : (permissionMode: PermissionMode) =>
                  updateInlineQueuedMessage((current) =>
                    current ? { ...current, permissionMode } : current,
                  ),
          }
        : null,
    [
      bottomPermissionConfig,
      inlineEditingQueuedMessage,
      isPermissionSnapshot,
      updateInlineQueuedMessage,
    ],
  );

  const environmentSummary = useMemo(
    () =>
      thread.environmentId !== null ? (
        <ThreadEnvironmentSummary
          projectName={projectName}
          environmentLabel={environmentLabel}
          environmentCompactLabel={environmentCompactLabel}
          environmentHost={environmentHost}
          environmentIcon={environmentIcon}
          environmentProviderName={environmentProviderName}
          environmentMachineProvider={environmentMachineProvider}
          environmentCheckout={environmentCheckout}
          onCreateNewThreadInEnvironment={onCreateNewThreadInEnvironment}
        />
      ) : null,
    [
      environmentCheckout,
      environmentCompactLabel,
      environmentHost,
      environmentIcon,
      environmentLabel,
      environmentMachineProvider,
      environmentProviderName,
      onCreateNewThreadInEnvironment,
      projectName,
      thread.environmentId,
    ],
  );
  const compactEnvironmentSummary = useMemo(() => {
    if (!onOpenThreadInfo) return null;
    if (environmentCheckout) {
      return (
        <ThreadDetailsButton
          icon="GitBranch"
          label={environmentCheckout.label}
          onOpenDetails={onOpenThreadInfo}
        />
      );
    }
    if (environmentLabel) {
      return (
        <ThreadDetailsButton
          icon={environmentIcon ?? "Layers"}
          label={environmentCompactLabel ?? environmentLabel}
          onOpenDetails={onOpenThreadInfo}
        />
      );
    }
    return null;
  }, [
    environmentCheckout,
    environmentCompactLabel,
    environmentIcon,
    environmentLabel,
    onOpenThreadInfo,
  ]);
  const activePromptModeCard = useMemo(
    () => (
      <ThreadPromptModeCard
        activePromptMode={activePromptMode}
        onExitPlanMode={handleExitPlanMode}
      />
    ),
    [activePromptMode, handleExitPlanMode],
  );
  const inlineEditSessionId = inlineEditingQueuedMessage?.editSessionId ?? null;
  const inlineEditQueuedMessageId =
    inlineEditingQueuedMessage?.queuedMessageId ?? null;
  const queuedMessageSelection = useMemo(
    () =>
      inlineEditingQueuedMessage
        ? readExecutionSelection({
            selectedProviderId: inlineProviderId,
            selectedThreadModel: inlineEditingQueuedMessage.model,
            reasoningLevel: inlineEditingQueuedMessage.reasoningLevel,
            serviceTier: inlineEditingQueuedMessage.serviceTier,
            supportsServiceTier,
            permissionMode: inlineEditingQueuedMessage.permissionMode,
          })
        : NO_INLINE_EDITOR_SELECTION,
    [inlineEditingQueuedMessage, supportsServiceTier, inlineProviderId],
  );
  const queuedMessageComposerSelection = useComposerHostSelection(
    `queued-message:${thread.id}:${inlineEditQueuedMessageId}:${inlineEditSessionId}`,
    queuedMessageSelection,
  );
  const queuedMessagePluginComposerHost =
    useMemo<PluginComposerHost | null>(() => {
      if (inlineEditSessionId === null || inlineEditQueuedMessageId === null) {
        return null;
      }
      const session = {
        editSessionId: inlineEditSessionId,
        queuedMessageId: inlineEditQueuedMessageId,
      };
      return {
        scope: {
          kind: "queued-message",
          threadId: thread.id,
          queuedMessageId: inlineEditQueuedMessageId,
        },
        textEffectKey: `queued-message:${thread.id}:${inlineEditQueuedMessageId}:${inlineEditSessionId}`,
        getCurrent: () =>
          readInlineQueuedMessageDraft(
            inlineEditingQueuedMessageRef,
            session,
            ENDED_EDIT_SESSION_DRAFT,
          ),
        subscribeDraft: subscribeInlineQueuedDraft,
        getSelection: queuedMessageComposerSelection.getSelection,
        subscribeSelection: queuedMessageComposerSelection.subscribeSelection,
        setDraft: (draft) =>
          writeInlineQueuedMessageDraft(
            inlineEditingQueuedMessageRef,
            session,
            draft,
            commitInlineQueuedMessage,
          ),
        isAvailable: () =>
          isInlineQueuedMessageEditSessionActive(
            inlineEditingQueuedMessageRef,
            session,
          ),
        focus: focusInlinePluginComposer,
      };
    }, [
      commitInlineQueuedMessage,
      focusInlinePluginComposer,
      inlineEditQueuedMessageId,
      inlineEditSessionId,
      inlineEditingQueuedMessageRef,
      queuedMessageComposerSelection,
      subscribeInlineQueuedDraft,
      thread.id,
    ]);
  const queuedMessageEditor = useMemo(() => {
    if (
      !inlineEditingQueuedMessage ||
      !inlineExecutionConfig ||
      !inlinePermissionConfig ||
      !queuedMessagePluginComposerHost
    ) {
      return null;
    }
    const { editSessionId, queuedMessageId } = inlineEditingQueuedMessage;
    const inlineEditor: QueuedMessageInlineEditor = {
      queuedMessageId,
      queuedMessageIndex: inlineEditingQueuedMessage.queuedMessageIndex,
      onDismiss: dismissInlineQueuedMessageEditor,
      content: (
        <>
          {thread.environmentId !== null ? (
            <QueuedMessageAssignment
              edit={inlineEditingQueuedMessage}
              queuedMessages={queuedMessages}
              currentProviderId={thread.providerId}
              environmentId={thread.environmentId}
              onSelect={(selection) =>
                updateInlineQueuedMessage((current) =>
                  current ? { ...current, ...selection } : current,
                )
              }
            />
          ) : null}
          {buildInlineDraftComposer({
            attachments: {
              projectId,
              isAttaching: isAttachingInlineFiles,
              pendingUploads: inlinePendingUploads,
              error: inlineAttachmentError,
              onAttachFiles: handleAttachInlineFiles,
              onUpdate: updateActiveComposerAttachments,
            },
            canModifierSubmit:
              inlineComposerDraftInput.length > 0 &&
              !isUpdateQueuedMessagePending,
            compactPromptPlaceholder,
            composerId: `${composerId}-queued-${queuedMessageId}`,
            draft: queuedMessagePluginComposerHost,
            editFocusNonce,
            execution: inlineExecutionConfig,
            executionReadOnly: inlineExecutionReadOnly,
            focusSessionKey: editSessionId,
            historyResetKey: `${thread.id}:${editSessionId}`,
            isSubmitting: isUpdateQueuedMessagePending,
            onSelectHistoryEntry: (draft) =>
              createCoreComposerActions(
                queuedMessagePluginComposerHost,
              ).restoreDraft(draft),
            permission: inlinePermissionConfig,
            permissionReadOnly: isPermissionSnapshot || inlineExecutionReadOnly,
            pluginComposerHost: queuedMessagePluginComposerHost,
            promptActions: queuedPromptActions,
            promptPlaceholder,
            submit: handleInlineComposerSubmit,
            submitMode: { kind: "ready" },
            textEffects: queuedComposerTextEffects,
            threadRuntimeDisplayStatus: runtimeDisplayStatus,
            typeahead: queuedTypeaheadConfig,
            collapseResetKey: `queued-message:${queuedMessageId}`,
          })}
        </>
      ),
    };
    return inlineEditor;
  }, [
    compactPromptPlaceholder,
    composerId,
    dismissInlineQueuedMessageEditor,
    editFocusNonce,
    handleAttachInlineFiles,
    handleInlineComposerSubmit,
    inlineAttachmentError,
    inlineComposerDraftInput.length,
    inlineEditingQueuedMessage,
    inlineExecutionConfig,
    inlineExecutionReadOnly,
    inlinePermissionConfig,
    isAttachingInlineFiles,
    isPermissionSnapshot,
    inlinePendingUploads,
    isUpdateQueuedMessagePending,
    projectId,
    queuedPromptActions,
    promptPlaceholder,
    queuedComposerTextEffects,
    queuedMessagePluginComposerHost,
    updateActiveComposerAttachments,
    runtimeDisplayStatus,
    thread.id,
    queuedTypeaheadConfig,
    thread.environmentId,
    thread.providerId,
    updateInlineQueuedMessage,
    queuedMessages,
  ]);
  usePublishPluginComposerHost(
    queuedMessageEditor
      ? queuedMessagePluginComposerHost
      : normalPluginComposerHost,
  );
  const sentMessageEditOperationId = sentMessageEdit?.operationId ?? null;
  const sentMessageSelection = useMemo(
    () =>
      readExecutionSelection({
        selectedProviderId: thread.providerId,
        selectedThreadModel: effectiveSelectedModel,
        reasoningLevel,
        serviceTier,
        supportsServiceTier,
        permissionMode,
      }),
    [
      effectiveSelectedModel,
      permissionMode,
      reasoningLevel,
      serviceTier,
      supportsServiceTier,
      thread.providerId,
    ],
  );
  const sentMessageComposerSelection = useComposerHostSelection(
    `sent-message:${thread.id}:${sentMessageEditOperationId}`,
    sentMessageSelection,
  );
  const sentMessagePluginComposerHost =
    useMemo<PluginComposerHost | null>(() => {
      if (sentMessageEditOperationId === null) {
        return null;
      }
      const operationId = sentMessageEditOperationId;
      return {
        scope: { kind: "thread", threadId: thread.id },
        textEffectKey: `sent-message:${thread.id}:${operationId}`,
        getCurrent: () =>
          readSentMessageEditDraft(
            sentMessageEditRef,
            operationId,
            ENDED_EDIT_SESSION_DRAFT,
          ),
        subscribeDraft: subscribeSentMessageEditDraft,
        getSelection: sentMessageComposerSelection.getSelection,
        subscribeSelection: sentMessageComposerSelection.subscribeSelection,
        setDraft: (nextDraft) =>
          writeSentMessageEditDraft(sentMessageEditRef, operationId, nextDraft),
        isAvailable: () =>
          isSentMessageEditActive(sentMessageEditRef, operationId),
        focus: focusInlinePluginComposer,
      };
    }, [
      focusInlinePluginComposer,
      sentMessageComposerSelection,
      sentMessageEditOperationId,
      sentMessageEditRef,
      subscribeSentMessageEditDraft,
      thread.id,
    ]);
  const sentMessageEditorPortal = useMemo(() => {
    if (!sentMessageEdit?.hostElement || !sentMessagePluginComposerHost) {
      return null;
    }
    const { hostElement, operationId } = sentMessageEdit;
    return createPortal(
      <InlineMessageEditorFrame
        cancelLabel="Stop editing sent message"
        label="Editing message"
        onCancel={sentMessageEdit.onCancel}
        variant="cap"
      >
        {buildInlineDraftComposer({
          attachments: {
            projectId,
            isAttaching: isAttachingSentMessageFiles,
            pendingUploads: sentMessagePendingUploads,
            error: sentMessageAttachmentError,
            onAttachFiles: handleAttachSentMessageFiles,
            onUpdate: (update) => {
              sentMessageEdit.updateDraft((current) => ({
                ...current,
                attachments: update(current.attachments),
              }));
            },
          },
          canModifierSubmit: canSubmitSentMessageEdit,
          compactPromptPlaceholder: "Edit message",
          composerId: `${composerId}-sent-${operationId}`,
          draft: sentMessagePluginComposerHost,
          editFocusNonce,
          execution: compactExecutionConfig,
          executionReadOnly: true,
          focusSessionKey: operationId,
          historyResetKey: `${thread.id}:${operationId}`,
          isSubmitting: sentMessageEdit.isSubmitting,
          onEscape: sentMessageEdit.onCancel,
          onSelectHistoryEntry: (nextDraft) =>
            createCoreComposerActions(
              sentMessagePluginComposerHost,
            ).restoreDraft(nextDraft),
          permission: bottomPermissionConfig,
          permissionReadOnly: true,
          pluginComposerHost: sentMessagePluginComposerHost,
          promptActions: inlinePromptActions,
          promptPlaceholder: "Edit message",
          submit: handleSentMessageEditSubmit,
          submitMode: sentMessageEditSubmitMode,
          submitTitle: "Submit edit (Enter)",
          suppressPluginComposerCustomizations: true,
          textEffects: sentMessageComposerTextEffects,
          threadRuntimeDisplayStatus: runtimeDisplayStatus,
          typeahead: inlineTypeaheadConfig,
          collapseResetKey: `sent-message:${operationId}`,
        })}
      </InlineMessageEditorFrame>,
      hostElement,
    );
  }, [
    bottomPermissionConfig,
    canSubmitSentMessageEdit,
    compactExecutionConfig,
    composerId,
    editFocusNonce,
    handleAttachSentMessageFiles,
    handleSentMessageEditSubmit,
    isAttachingSentMessageFiles,
    sentMessagePendingUploads,
    projectId,
    inlinePromptActions,
    runtimeDisplayStatus,
    sentMessageAttachmentError,
    sentMessageComposerTextEffects,
    sentMessageEdit,
    sentMessageEditSubmitMode,
    sentMessagePluginComposerHost,
    thread.id,
    inlineTypeaheadConfig,
  ]);
  const contextBannerKey = `thread-prompt-context-banner:${thread.id}`;
  const childThreadsBannerKey = `thread-child-threads-banner:${thread.id}`;
  const promptStack = useMemo(
    () => (
      <>
        <ThreadWorkflowStack
          workflows={activeWorkflows}
          isStackExpanded={isWorkflowStackExpanded}
          onToggleStack={() =>
            setWorkflowStackExpandedThreadId((current) =>
              current === thread.id ? null : thread.id,
            )
          }
          expandedWorkflowIds={expandedWorkflowIds}
          onToggleWorkflow={toggleWorkflowExpanded}
        />
        <ThreadBackgroundCommandsCard
          commands={activeBackgroundCommands}
          isExpanded={isBackgroundCommandsExpanded}
          onToggle={() => setIsBackgroundCommandsExpanded((value) => !value)}
        />
        {shouldHideComposer ? null : activePromptModeCard}
        <ThreadTodoCard
          pendingTodos={
            thread.archivedAt === null && environmentGoneStatus === null
              ? pendingTodos
              : null
          }
          isExpanded={isTodoExpanded}
          onToggle={() => setIsTodoExpanded((value) => !value)}
        />
        {environmentHostId &&
        thread.archivedAt === null &&
        environmentGoneStatus === null ? (
          <ThreadMachineStatus hostId={environmentHostId} />
        ) : null}
        <ThreadChildThreadsBanner
          key={childThreadsBannerKey}
          childThreads={
            thread.archivedAt === null && environmentGoneStatus === null
              ? childThreadsSection
              : null
          }
          isExpanded={isChildThreadsExpanded}
          onExpandedChange={setIsChildThreadsExpanded}
        />
        {nextChatGPT && !isHandoffSelection && !teamMode && (
          <div
            className="flex items-center justify-between gap-2 p-2 text-xs"
            role="status"
          >
            <span>
              {autoLanguage === "ru" ? "Следующее сообщение" : "Next message"} ·
              ChatGPT · {nextChatGPT} ·{" "}
              {autoLanguage === "ru"
                ? "Команды с подтверждением"
                : "Ask before commands"}
            </span>
            <button
              type="button"
              className="rounded-full border border-border px-2 py-1"
              onClick={() => stageChatGPT(thread.id, null)}
            >
              {autoLanguage === "ru" ? "Отменить" : "Cancel"}
            </button>
          </div>
        )}
        {once && !nextChatGPT && (
          <div
            className="flex items-center justify-between gap-2 p-2 text-xs"
            role="status"
          >
            {autoLanguage === "ru" ? "На один запрос" : "Next request"} ·{" "}
            {once.model} · {once.reasoningLevel} · Standard
            <button
              type="button"
              className="rounded-full border border-border px-2 py-1"
              onClick={() => setOneShot(null)}
            >
              {autoLanguage === "ru" ? "Отменить" : "Cancel"}
            </button>
          </div>
        )}
        <ThreadPromptContextBanner
          key={contextBannerKey}
          archivedSection={
            thread.archivedAt !== null
              ? {
                  archivedAt: thread.archivedAt,
                  onUnarchive: handleUnarchiveCurrentThread,
                  unarchivePending: isUnarchiveCurrentThreadPending,
                }
              : null
          }
          environmentGoneSection={
            environmentGoneStatus === null
              ? null
              : {
                  status: environmentGoneStatus,
                  ...(canRestoreEnvironment
                    ? {
                        onRestore: handleRestoreCurrentEnvironment,
                        restorePending: isRestoreCurrentEnvironmentPending,
                      }
                    : {}),
                }
          }
          input={{
            threadId: thread.id,
            projectId: thread.projectId,
            environment:
              contextEnvironmentId === null
                ? null
                : { id: contextEnvironmentId },
          }}
          core={{
            parentThread: parentThreadSection,
          }}
          expandedSegment={expandedBannerSegment}
          onToggleSegment={handleToggleBannerSegment}
        />
        {modelFallback ? (
          <ThreadModelFallbackCard
            key={`${thread.id}:${modelFallback.sourceSeq}`}
            fallback={modelFallback}
            threadId={thread.id}
          />
        ) : null}
        {shouldHideComposer ? null : queuedMessagesPending ? (
          <QueuedMessagesPendingCard queuedMessageCount={queuedMessageCount} />
        ) : (
          <LazyQueuedMessagesList
            attachedToComposer={true}
            queuedMessages={drawerQueuedMessages}
            resolveMentionLink={resolveMentionLink}
            inlineEditor={queuedMessageEditor ?? undefined}
            sendAction={shouldSteerWhenReady ? "steer-when-ready" : "send-now"}
            sendDisabled={
              submitMode.kind === "blocked" ||
              runtimeDisplayStatus === "waiting-for-host" ||
              isFollowUpSubmitting ||
              isQueueMutationPending
            }
            actionDisabled={isQueueMutationPending}
            processingMessageId={displayedProcessingQueuedMessage?.id ?? null}
            processingAction={displayedProcessingQueuedMessage?.action ?? null}
            onSend={handleSendQueuedMessage}
            onReorder={handleReorderQueuedMessage}
            onSetGroupBoundary={handleSetQueuedMessageGroupBoundary}
            onEdit={beginEditQueuedMessage}
            onChangeSendTime={handleChangeQueuedMessageSendTime}
            onDelete={handleDeleteQueuedMessage}
            expanded={queueExpanded}
            onExpandedChange={setQueueExpanded}
            threadStatus={thread.status}
          />
        )}
      </>
    ),
    [
      queueExpanded,
      setQueueExpanded,
      childThreadsBannerKey,
      once,
      nextChatGPT,
      teamMode,
      isHandoffSelection,
      autoLanguage,
      contextBannerKey,
      isChildThreadsExpanded,
      environmentHostId,
      expandedBannerSegment,
      contextEnvironmentId,
      thread.projectId,
      thread.status,
      handleChangeQueuedMessageSendTime,
      handleDeleteQueuedMessage,
      beginEditQueuedMessage,
      handleReorderQueuedMessage,
      handleSendQueuedMessage,
      handleSetQueuedMessageGroupBoundary,
      handleToggleBannerSegment,
      handleUnarchiveCurrentThread,
      handleRestoreCurrentEnvironment,
      canRestoreEnvironment,
      environmentGoneStatus,
      isFollowUpSubmitting,
      isRestoreCurrentEnvironmentPending,
      isUnarchiveCurrentThreadPending,
      isQueueMutationPending,
      queuedMessageEditor,
      activePromptModeCard,
      isTodoExpanded,
      activeWorkflows,
      isWorkflowStackExpanded,
      expandedWorkflowIds,
      toggleWorkflowExpanded,
      activeBackgroundCommands,
      isBackgroundCommandsExpanded,
      modelFallback,
      parentThreadSection,
      childThreadsSection,
      pendingTodos,
      displayedProcessingQueuedMessage,
      queuedMessageCount,
      drawerQueuedMessages,
      queuedMessagesPending,
      resolveMentionLink,
      runtimeDisplayStatus,
      shouldSteerWhenReady,
      shouldHideComposer,
      submitMode.kind,
      thread.archivedAt,
      thread.id,
    ],
  );

  const pendingInteractionNode = useMemo(() => {
    if (!hasPendingInteraction || shouldHideComposer) {
      return null;
    }
    return (
      <ThreadPendingInteractionBanners
        interactions={orderedPendingInteractions}
        threadId={thread.id}
      />
    );
  }, [
    hasPendingInteraction,
    orderedPendingInteractions,
    shouldHideComposer,
    thread.id,
  ]);
  const pendingInteractionStack = useMemo(
    () => (
      <>
        <ThreadChildThreadsBanner
          key={childThreadsBannerKey}
          childThreads={childThreadsSection}
          isExpanded={isChildThreadsExpanded}
          onExpandedChange={setIsChildThreadsExpanded}
        />
        {activePromptMode ? activePromptModeCard : null}
      </>
    ),
    [
      activePromptMode,
      activePromptModeCard,
      childThreadsBannerKey,
      childThreadsSection,
      isChildThreadsExpanded,
    ],
  );

  const sessionOptionsControl =
    teamMode ||
    isHandoffSelection ||
    placedSessionOptions.footer.length === 0 ? null : (
      <SessionOptionsMenu
        options={placedSessionOptions.footer}
        choices={sessionOptionChoices.choices}
        onChange={sessionOptionChoices.choose}
      />
    );

  const bottomContent = (
    <QueueDraftWithModel
      key={`${thread.id}:${thread.environmentId}`}
      draft={promptDraft}
      queuedMessages={queuedMessages}
      threadId={thread.id}
      environmentId={thread.environmentId}
      available={
        !teamMode &&
        !destinationBlocked &&
        !shouldHideComposer &&
        !isHandoffSelection
      }
      hasInput={hasPromptDraftInput}
      initial={{
        providerId: thread.providerId,
        providerSwitchPolicy: "manual",
        dependsOnQueuedMessageIds: [],
        model: effectiveSelectedModel,
        permissionMode,
        reasoningLevel,
        serviceTier: serviceTier ?? DEFAULT_SERVICE_TIER,
      }}
      disabled={
        !hasPromptDraftInput ||
        isAttachingBottomFiles ||
        isFollowUpSubmitting ||
        isQueueMutationPending
      }
    >
      {(queueWithModelAction) => (
        <FollowUpPromptBox
          workspaceLayout={workspaceLayout}
          id={composerId}
          attachments={bottomAttachmentsConfig}
          stack={pendingInteractionNode ? pendingInteractionStack : promptStack}
          pendingInteraction={pendingInteractionNode}
          activePromptMode={isHandoffSelection ? null : activePromptMode}
          composer={shouldHideComposer ? null : bottomComposerConfig}
          pluginComposerHost={normalPluginComposerHost}
          voiceDraft={promptDraft}
          pluginComposerScope={normalPluginComposerHost.scope}
          textEffects={promptTextEffects}
          collapseResetKey={thread.id}
          focusEndKey={bottomFocusEndKey}
          environmentSummary={environmentSummary}
          compactEnvironmentSummary={compactEnvironmentSummary}
          contextWindowUsage={teamMode ? null : (contextWindowUsage ?? null)}
          compactBeforeSend={
            teamMode || compactBeforeSendTokens === null
              ? null
              : {
                  compactFirst,
                  tokens: compactBeforeSendTokens,
                  onCompactFirstChange: (next) =>
                    setFullHistoryThreadId(next ? null : thread.id),
                }
          }
          execution={bottomExecutionConfig}
          permission={bottomPermissionConfig}
          permissionReadOnly={isPermissionSnapshot}
          sessionOptionsControl={sessionOptionsControl}
          typeahead={typeaheadConfig}
          promptActions={promptActions}
          isPrimaryComposer={isPrimaryComposer}
          internal_DO_NOT_USE_queueWithModelAction={queueWithModelAction}
        />
      )}
    </QueueDraftWithModel>
  );

  return (
    <>
      {sentMessageEditorPortal}
      {bottomContent}
      {thread.environmentId !== null ? (
        <ThreadProviderSwitchDialog
          key={thread.id}
          threadId={thread.id}
          environmentId={thread.environmentId}
          open={
            isProviderSwitchOpen &&
            providerSwitchRequest?.threadId === thread.id
          }
          onOpenChange={setProviderSwitchOpen}
          selection={
            providerSwitchRequest?.threadId === thread.id
              ? providerSwitchRequest.selection
              : null
          }
        />
      ) : null}
    </>
  );
}
