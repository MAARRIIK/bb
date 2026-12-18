import { resolveAgentTeamPolicyContext } from "../teams/agent-team-policy-context.js";
import { getAgentTeamThreadOwner } from "../teams/agent-team-thread-ownership.js";
import { resolveProviderExecutionEnvironment } from "../providers/provider-execution-environment.js";
import { resolveThreadProviderAccountBinding } from "../providers/provider-account-bindings.js";
import { isDeepStrictEqual } from "node:util";
import {
  getEnvironment,
  getHost,
  getProject,
  getThread,
  getAgentTeamRuntimeContext,
  getAgentTeamGraphScope,
  getAgentTeamGraphRuntimeInputDisposition,
} from "@bb/db";
import { PLUGIN_DYNAMIC_INSTRUCTIONS_MAX_CHARS } from "@get-bb/plugin-sdk/internal/host-policy";
import type {
  DynamicTool,
  InstructionMode,
  PermissionEscalation,
  Thread,
  ThreadTurnInitiator,
  EnvironmentStatus,
  ProviderAccountBindingSnapshot,
} from "@bb/domain";
import type {
  HostDaemonContributedEnvEntry,
  HostDaemonInjectedSkillSource,
} from "@bb/host-daemon-contract";
import { ApiError } from "../../errors.js";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { throwEnvironmentNotReady } from "../lib/lifecycle-api-errors.js";
import { requireLiveThreadStoragePath } from "./thread-storage.js";
import {
  listPluginAgentTools,
  listPluginInstructionContributions,
  getPluginSkillRootContributions,
  resolvePluginAgentConfiguration,
} from "../plugins/plugin-agent-contributions.js";
import { resolveSkillCatalog } from "../skills/skill-catalog.js";
import { discoverPluginSkillIds } from "../skills/injected-skills.js";
import { UPDATE_ENVIRONMENT_DIRECTORY_TOOL } from "./thread-environment-directory.js";
import {
  DATA_DIR_AGENT_INSTRUCTIONS_RELATIVE_PATH,
  WORKSPACE_AGENT_INSTRUCTIONS_RELATIVE_PATH,
  readDataDirAgentInstructions,
} from "./workspace-agent-instructions.js";
import { readWorkspaceAgentContext } from "./workspace-agent-context.js";
import { renderWorkspaceFolderInstructions } from "./workspace-folder-instructions.js";
import { resolveDeprecatedWorkspaceProvisionType } from "../environments/environment-response.js";
import { markTurnTraceSpan } from "../system/turn-trace.js";
import { sliceUtf16Head } from "@bb/text-utils";
import { resolveAgentTeamRoleInstructions } from "../teams/agent-team-runtime-context.js";
import {
  buildAgentTeamTools,
  resolveAgentTeamOperationName,
} from "../teams/agent-team-tool-definitions.js";

const UPDATE_ENVIRONMENT_DIRECTORY_INSTRUCTIONS =
  "If the user asks you to move this thread to another checkout, worktree, or directory, make sure the target directory exists, then call `update_environment_directory` with its absolute path. After it succeeds, end the current turn; bb starts the next turn in the updated environment automatically so you can continue there.";

export interface ThreadRuntimeCommandEnvironment {
  hostId: string;
  id: string;
  path: string | null;
  status: EnvironmentStatus;
}

interface ResolveThreadRuntimeCommandConfigArgs {
  sourceCodexBindingId?: string;
  environment: ThreadRuntimeCommandEnvironment;
  model: string;
  thread: Thread;
}

interface ResolvePermissionEscalationArgs {
  initiator: ThreadTurnInitiator;
}

export interface ResolvedThreadRuntimeCommandConfig {
  accountBinding: ProviderAccountBindingSnapshot | null;
  additionalWorkspaceFolders: string[];
  contributedEnv: HostDaemonContributedEnvEntry[];
  dynamicTools: DynamicTool[];
  injectedSkillSources: HostDaemonInjectedSkillSource[];
  instructionMode: InstructionMode;
  instructions: string;
  projectId: string;
  providerId: string;
  providerSessionId: string | null;
  threadStoragePath: string;
  workspacePath: string;
}

function requireWorkspacePath(
  environment: ThreadRuntimeCommandEnvironment,
): string {
  if (!environment.path) {
    throwEnvironmentNotReady(environment);
  }

  return environment.path;
}

interface DynamicToolContribution {
  tool: DynamicTool;
  instructions: string | null;
  pluginId: string | null;
}

function resolveDynamicTools(
  pluginTools: ReturnType<typeof listPluginAgentTools>,
  includeDirectoryTool: boolean,
): DynamicToolContribution[] {
  if (
    pluginTools.some(
      (contribution) =>
        resolveAgentTeamOperationName(contribution.tool.name) !== null,
    )
  ) {
    throw new ApiError(
      409,
      "agent_team_tool_name_reserved",
      "A plugin tool conflicts with a reserved team operation",
    );
  }
  return [
    ...(includeDirectoryTool
      ? [
          {
            tool: UPDATE_ENVIRONMENT_DIRECTORY_TOOL,
            instructions: UPDATE_ENVIRONMENT_DIRECTORY_INSTRUCTIONS,
            pluginId: null,
          },
        ]
      : []),
    ...pluginTools.map((contribution) => ({
      tool: contribution.tool,
      instructions: contribution.instructions,
      pluginId: contribution.pluginId,
    })),
  ];
}

export function resolvePermissionEscalation(
  args: ResolvePermissionEscalationArgs,
): PermissionEscalation {
  if (args.initiator !== "user") {
    return "deny";
  }

  return "ask";
}

export async function resolveThreadRuntimeCommandConfig(
  deps: LoggedWorkSessionDeps,
  args: ResolveThreadRuntimeCommandConfigArgs,
): Promise<ResolvedThreadRuntimeCommandConfig> {
  markTurnTraceSpan("runtimeConfig.started");
  const threadSession = getThread(deps.db, args.thread.id);
  if (!threadSession)
    throw new ApiError(404, "thread_not_found", "Thread not found");
  const { providerSessionId } = threadSession;
  const bindingArgs = {
    threadId: args.thread.id,
    hostId: args.environment.hostId,
    providerId: args.sourceCodexBindingId ? "codex" : args.thread.providerId,
  };
  const accountBinding = resolveThreadProviderAccountBinding(
    deps.db,
    bindingArgs,
  );
  if (
    args.sourceCodexBindingId &&
    (args.thread.providerId !== "chatgpt" ||
      accountBinding?.bindingId !== args.sourceCodexBindingId)
  )
    throw new ApiError(
      409,
      "account_binding_changed",
      "The source Codex binding changed while preparing ChatGPT.",
    );
  const workspacePath = requireWorkspacePath(args.environment);
  const project = getProject(deps.db, args.thread.projectId);
  if (!project) {
    throw new ApiError(404, "project_not_found", "Project not found");
  }
  const environment = getEnvironment(deps.db, args.environment.id);
  if (!environment) {
    throw new ApiError(404, "environment_not_found", "Environment not found");
  }
  const host = getHost(deps.db, args.environment.hostId);
  if (!host) {
    throw new ApiError(404, "host_not_found", "Host not found");
  }

  const teamPolicyContext = resolveAgentTeamPolicyContext(
    deps.db,
    args.thread.id,
  );
  const additionalWorkspaceFolders: string[] = [];
  const workspaceAgentContext = await readWorkspaceAgentContext(deps, {
    includeAgentInstructions: true,
    hostId: args.environment.hostId,
    workspacePath,
    folderPaths:
      additionalWorkspaceFolders.length > 0
        ? [workspacePath, ...additionalWorkspaceFolders]
        : [],
  });
  markTurnTraceSpan("runtimeConfig.workspaceRead");
  const pluginSkillRoots = getPluginSkillRootContributions();
  const skillIdsByPlugin = await discoverPluginSkillIds(deps.logger, {
    pluginSkillRoots,
    skillTreeRegistry: deps.skillTreeRegistry,
  });
  const conditionalConfiguration = await resolvePluginAgentConfiguration({
    context: {
      experimental_teamContext: teamPolicyContext,
      thread: {
        id: args.thread.id,
        title: args.thread.title,
        parentThreadId: args.thread.parentThreadId,
        sourceThreadId: args.thread.sourceThreadId,
      },
      project: {
        id: project.id,
        kind: project.kind,
        name: project.name,
        gitRemoteUrl: project.gitRemoteUrl,
      },
      environment: {
        id: environment.id,
        name: environment.name,
        path: environment.path,
        branchName: environment.branchName,
        workspaceProvisionType: resolveDeprecatedWorkspaceProvisionType(
          environment.environmentProviderId,
        ),
      },
      host: { id: host.id, name: host.name },
      provider: {
        id: args.thread.providerId,
        model: args.model,
        capabilities: {
          supportsNativeUserQuestion:
            deps.providerRegistry.get(args.thread.providerId)?.info.capabilities
              .supportsNativeUserQuestion ?? false,
        },
      },
      origin: {
        kind: args.thread.originKind,
        pluginId: args.thread.originPluginId,
      },
    },
    skillIdsByPlugin,
  });
  markTurnTraceSpan("runtimeConfig.pluginConfig");
  const contributedEnv = await resolveProviderExecutionEnvironment(deps, {
    hostId: host.id,
    projectId: project.id,
    threadId: args.thread.id,
    providerId: args.thread.providerId,
  });
  markTurnTraceSpan("runtimeConfig.env");
  const injectedSkillSources = (
    await resolveSkillCatalog(deps, {
      projectSkillSources: workspaceAgentContext.projectSkillSources,
      sharedSkillSources: workspaceAgentContext.sharedSkills.runtimeSources,
      pluginSkillSelections: conditionalConfiguration.selectedSkillIdsByPlugin,
    })
  ).map((entry) => entry.runtimeSource);
  const dataDirAgentInstructions = readDataDirAgentInstructions(
    deps.logger,
    deps.config.dataDir,
  );
  const dynamicToolContributions = resolveDynamicTools(
    conditionalConfiguration.tools,
    getAgentTeamThreadOwner(deps.db, args.thread.id) === null,
  );
  const dynamicTools = dynamicToolContributions.map(
    (contribution) => contribution.tool,
  );
  const instructionSections: string[] = [];
  const workspaceFolderInstructions = renderWorkspaceFolderInstructions(
    workspaceAgentContext.folders,
  );
  if (workspaceFolderInstructions !== null) {
    instructionSections.push(workspaceFolderInstructions);
  }
  for (const contribution of dynamicToolContributions) {
    if (!contribution.instructions) continue;
    if (contribution.pluginId === null) {
      instructionSections.push(contribution.instructions);
    } else {
      instructionSections.push(
        `The following instructions come from the BB plugin "${contribution.pluginId}" for its tool "${contribution.tool.name}":`,
        contribution.instructions,
      );
    }
  }
  for (const contribution of listPluginInstructionContributions()) {
    let text = contribution.provider({
      experimental_teamContext: teamPolicyContext,
      threadId: args.thread.id,
      projectId: args.thread.projectId,
    });
    if (text === null || text.trim().length === 0) continue;
    text = sliceUtf16Head(text, PLUGIN_DYNAMIC_INSTRUCTIONS_MAX_CHARS);
    instructionSections.push(
      `The following instructions come from the BB plugin "${contribution.pluginId}":`,
      text,
    );
  }
  for (const contribution of conditionalConfiguration.dynamicInstructions) {
    instructionSections.push(
      `The following dynamic instructions come from the BB plugin "${contribution.pluginId}":`,
      contribution.text,
    );
  }
  if (dataDirAgentInstructions) {
    instructionSections.push(
      `The following user instructions come from <dataDir>/${DATA_DIR_AGENT_INSTRUCTIONS_RELATIVE_PATH}:`,
      dataDirAgentInstructions,
    );
  }
  if (workspaceAgentContext.agentInstructions) {
    instructionSections.push(
      `The following workspace instructions come from ${WORKSPACE_AGENT_INSTRUCTIONS_RELATIVE_PATH}:`,
      workspaceAgentContext.agentInstructions,
    );
  }
  const threadStoragePath = await requireLiveThreadStoragePath(deps, {
    hostId: args.environment.hostId,
    threadId: args.thread.id,
  });
  const teamInstructions = resolveAgentTeamRoleInstructions(
    deps.db,
    args.thread.id,
  );
  if (teamInstructions !== null) instructionSections.unshift(teamInstructions);
  const teamContext = getAgentTeamRuntimeContext(deps.db, args.thread.id);
  if (teamContext !== null) {
    const disposition = getAgentTeamGraphRuntimeInputDisposition(deps.db, {
      executionId: teamContext.execution.id,
    });
    const scope =
      disposition === null
        ? null
        : getAgentTeamGraphScope(deps.db, disposition.scopeId);
    if (disposition !== null && scope === null)
      throw new ApiError(
        409,
        "agent_team_compiler_unavailable",
        "The persisted team compiler scope is unavailable",
      );
    dynamicTools.push(
      ...buildAgentTeamTools(
        teamContext.request.snapshot,
        teamContext.task.roleId,
        disposition?.kind ?? null,
        scope?.compilerVersion ?? null,
      ),
    );
  }
  markTurnTraceSpan("runtimeConfig.built");
  if (
    !isDeepStrictEqual(
      accountBinding,
      resolveThreadProviderAccountBinding(deps.db, bindingArgs),
    )
  )
    throw new ApiError(
      409,
      "account_binding_changed",
      "The account binding changed while preparing the conversation",
    );
  return {
    accountBinding: args.sourceCodexBindingId ? null : accountBinding,
    additionalWorkspaceFolders,
    contributedEnv,
    dynamicTools,
    injectedSkillSources,
    instructionMode: "append",
    instructions: instructionSections.join("\n\n"),
    projectId: args.thread.projectId,
    providerId: args.thread.providerId,
    providerSessionId,
    threadStoragePath,
    workspacePath,
  };
}
