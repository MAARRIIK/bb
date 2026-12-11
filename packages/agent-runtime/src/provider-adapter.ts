import type { QuotaNativeRequest } from "@bb/domain";
import type {
  ClientTurnRequestId,
  ProviderAccountBindingSnapshot,
  ProviderAccountProfileSelector,
  DynamicTool,
  InstructionMode,
  JsonObject,
  PromptInput,
  PromptMode,
  ReasoningLevel,
  RuntimePermissionPolicy,
  ServiceTier,
  SessionOptionSelections,
} from "@bb/domain";
import type {
  AgentRuntimeBridgeLaunch,
  AgentRuntimeSkillRoot,
} from "./types.js";

export interface CreateBridgeAdapterOptions {
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  bridgeBundleDir?: string;
  bridgeNodeEnv?: Record<string, string>;
  bridgeNodeExecutablePath?: string;
}

export type ProviderExecutionContext = {
  accountBinding?: ProviderAccountBindingSnapshot | null;
  accountProfile?: ProviderAccountProfileSelector;
  model?: string;
  serviceTier?: ServiceTier;
  reasoningLevel?: ReasoningLevel;
  promptMode?: PromptMode;
  sessionOptions?: SessionOptionSelections;
  providerOptions: JsonObject;
  instructions?: string;
  envVars?: Record<string, string>;
  additionalWorkspaceWriteRoots: readonly string[];
} & RuntimePermissionPolicy;

type ProviderMaintenanceContext = {
  accountBinding?: ProviderAccountBindingSnapshot | null;
  accountProfile?: ProviderAccountProfileSelector;
  cwd?: string;
};

export type AdapterCommand =
  | {
      type: "skills/configure";
      skillRoots: readonly AgentRuntimeSkillRoot[];
    }
  | {
      type: "model/list";
      accountBinding?: ProviderAccountBindingSnapshot | null;
      accountProfile?: ProviderAccountProfileSelector;
      cwd?: string;
      selectedModel?: string;
      envVars: Record<string, string>;
    }
  | {
      type: "provider/account/current";
      cwd: string;
      envVars: Record<string, string>;
      accountBinding: ProviderAccountBindingSnapshot | null;
      accountProfile?: ProviderAccountProfileSelector;
    }
  | { type: "provider/account/profiles/list" }
  | { type: "provider/account/profiles/create" }
  | { type: "provider/account/profiles/revoke"; profileId: string }
  | { type: "commands/list"; cwd: string; envVars: Record<string, string> }
  | {
      type: "provider/health";
      cwd?: string;
      envVars: Record<string, string>;
    }
  | { type: "provider/quota/reset"; request: QuotaNativeRequest }
  | { type: "provider/usage"; cwd?: string }
  | {
      type: "provider/installation/status";
      cwd?: string;
      requirement?: "thread_rewind";
      checkUpdates: boolean;
      envVars: Record<string, string>;
    }
  | {
      type: "provider/installation/run";
      action: "install" | "update";
      cwd?: string;
      envVars: Record<string, string>;
    }
  | {
      type: "thread/start";
      threadId: string;
      cwd: string;
      options: ProviderExecutionContext;
      dynamicTools?: DynamicTool[];
      instructionMode: InstructionMode;
    }
  | {
      type: "thread/resume";
      threadId: string;
      cwd: string;
      providerThreadId: string;
      options: ProviderExecutionContext;
      dynamicTools?: DynamicTool[];
      instructionMode: InstructionMode;
    }
  | {
      type: "thread/fork";
      threadId: string;
      cwd: string;
      sourceProviderThreadId: string;
      sourceProviderCheckpointId?: string;
      options: ProviderExecutionContext;
      dynamicTools?: DynamicTool[];
      instructionMode: InstructionMode;
    }
  | {
      type: "turn/start";
      threadId: string;
      providerThreadId: string;
      input: PromptInput[];
      clientRequestId: ClientTurnRequestId;
      identityRequestId?: string;
      options: ProviderExecutionContext;
    }
  | {
      type: "turn/steer";
      threadId: string;
      providerThreadId: string;
      expectedTurnId: string;
      input: PromptInput[];
      clientRequestId: ClientTurnRequestId;
      options: ProviderExecutionContext;
    }
  | {
      type: "thread/stop";
      threadId: string;
      providerThreadId: string;
      activeTurnId: string | null;
    }
  | ({
      type: "thread/discard";
      threadId: string;
      providerThreadId: string;
    } & ProviderMaintenanceContext)
  | ({
      type: "thread/goal/clear";
      threadId: string;
      providerThreadId: string;
    } & ProviderMaintenanceContext)
  | ({
      type: "thread/name/set";
      threadId: string;
      providerThreadId: string;
      title: string;
    } & ProviderMaintenanceContext)
  | ({
      type: "thread/archive";
      threadId: string;
      providerThreadId: string;
    } & ProviderMaintenanceContext)
  | ({
      type: "thread/unarchive";
      threadId: string;
      providerThreadId: string;
    } & ProviderMaintenanceContext);
