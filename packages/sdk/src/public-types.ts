export type {
  ProviderAccountProfileSelector,
  ProviderAccountProfileId,
  ProviderAccountRef,
  CallerExecutionInputSource,
  ContextSnapshot,
  ContextCategory,
  ContextEntry,
  GitBranchSelection,
  JsonValue,
  PermissionMode,
  PromptInput,
  PromptTextMention,
  ReasoningLevel,
  ServiceTier,
  ThreadStatus,
} from "@bb/domain";
export type {
  ProviderProfileSignInStartRequest,
  ProviderProfileSignInRunRequest,
  ProviderProfileSignInResponse,
  ProviderAccountBindingInfo,
  ProviderAccountRegistryResponse,
  ProviderAccountRegistryScope,
  ProviderAccountRegistryRenameRequest,
  ProviderAccountRegistryEntryRequest,
  ProviderAccountRegistryDefaultRequest,
  ProviderAccountBindingCaptureRequest,
  ProviderAccountProfileInfo,
  ProviderAccountProfilesListResponse,
  ProviderAccountProfileCreateResponse,
  ProviderAccountProfileRevokeRequest,
  ProviderAccountProfileLogoutRequest,
  ProviderAccountProfileRevokeResponse,
  ProviderAccountBindingCaptureResponse,
  CreateExecutionInputSources,
  EnvironmentArgs,
  ExistingThreadExecutionInputSources,
  UnmanagedBranchSpec,
  WorkspaceArgs,
} from "@bb/server-contract";

export type * from "./realtime.js";
export type * from "./areas/environments.js";
export type * from "./areas/files.js";
export type * from "./areas/guide.js";
export type * from "./areas/hosts.js";
export type * from "./areas/plugins.js";
export type * from "./areas/prompt-history.js";
export type * from "./areas/projects.js";
export type * from "./areas/agent-teams.js";
export type { AgentTeamDefinition } from "@bb/domain";
export type {
  AgentTeamDestination,
  ProjectAgentTeamsResponse,
  ProjectAgentTeamBinding,
  SaveAgentTeamRequest,
  SetProjectAgentTeamRequest,
} from "@bb/server-contract";
export type * from "./areas/providers.js";
export type * from "./areas/status.js";
export type * from "./areas/system.js";
export type * from "./areas/terminals.js";
export type * from "./areas/theme.js";
export type * from "./areas/thread-sections.js";
export type * from "./areas/threads.js";
export type * from "./areas/provider-switch.js";
export type * from "./areas/desktop-browsers.js";
export type {
  ExperimentalWebConnectionsArea,
  WebProfile,
  WebProviderId,
  WebProfileCreate,
  WebProfileAction,
} from "./areas/web-connections.js";
export type * from "./areas/server.js";

export type { OwnerAuthStatus, OwnerAuthLogin } from "@bb/server-contract";
export type { ExperimentalOwnerAuthArea } from "./areas/owner-auth.js";
export type {
  ExperimentalIdeToolsArea,
  HelperPrepare,
  HelperProposal,
  IdeSearch,
  IdeSearchResult,
  DiagnosticExport,
  PortableSnapshot,
  PortablePreferences,
  PortableApply,
  PortableReset,
} from "./areas/ide-tools.js";

export type {
  ExperimentalQuotaArea,
  QuotaRead,
  QuotaInventory,
  QuotaLedger,
  QuotaTarget,
  QuotaSnapshot,
  QuotaWindow,
} from "./areas/quota.js";

export type {
  QuotaResetState,
  QuotaResetManual,
  QuotaResetTargets,
  QuotaResetPolicyInput,
  QuotaResetTarget,
  QuotaAutoPolicy,
  QuotaResetRecord,
} from "./areas/quota.js";
