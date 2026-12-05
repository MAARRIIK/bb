import type {
  AgentRuntimeContributedEnvEntry,
  AgentRuntimeShellEnvironment,
  AgentRuntimeBridgeLaunch,
} from "./types.js";

interface ThreadShellEnvironmentArgs {
  environmentId: string;
  projectId?: string;
  threadStoragePath?: string;
  threadId: string;
}

interface BuildThreadShellEnvironmentArgs extends ThreadShellEnvironmentArgs {
  baseShellEnv: AgentRuntimeShellEnvironment | undefined;
}

export function buildThreadShellEnvironment(
  args: BuildThreadShellEnvironmentArgs,
): Record<string, string> {
  return {
    ...(args.baseShellEnv ?? {}),
    ...(args.projectId ? { BB_PROJECT_ID: args.projectId } : {}),
    ...(args.threadStoragePath
      ? { BB_THREAD_STORAGE: args.threadStoragePath }
      : {}),
    BB_THREAD_ID: args.threadId,
    BB_ENVIRONMENT_ID: args.environmentId,
  };
}

function resolveContributedEnvValue(
  contribution: AgentRuntimeContributedEnvEntry,
  baseShellEnv: AgentRuntimeShellEnvironment | undefined,
): string | null {
  if (typeof contribution.value === "string") return contribution.value;
  const serverUrl = baseShellEnv?.BB_SERVER_URL;
  return serverUrl === undefined
    ? null
    : `${serverUrl}${contribution.value.serverPath}`;
}

export function resolveContributedEnvironment(
  contributedEnv: readonly AgentRuntimeContributedEnvEntry[],
  baseShellEnv: AgentRuntimeShellEnvironment | undefined,
  policy?: Pick<AgentRuntimeBridgeLaunch, "pluginId" | "privateEnvNames">,
): Record<string, string> {
  const envVars: Record<string, string> = {};
  for (const contribution of contributedEnv) {
    if (!acceptContribution(contribution, policy)) continue;
    const value = resolveContributedEnvValue(contribution, baseShellEnv);
    if (value !== null) envVars[contribution.name] = value;
  }
  return envVars;
}

function acceptContribution(
  contribution: AgentRuntimeContributedEnvEntry,
  policy:
    | Pick<AgentRuntimeBridgeLaunch, "pluginId" | "privateEnvNames">
    | undefined,
): boolean {
  return (
    !policy?.privateEnvNames?.includes(contribution.name) ||
    ("plugin" in contribution.source &&
      contribution.source.plugin === policy.pluginId)
  );
}

function maskDiagnosticValue(
  name: string,
  value: string,
  policy:
    | Pick<AgentRuntimeBridgeLaunch, "pluginId" | "privateEnvNames">
    | undefined,
): string | { masked: true } {
  return policy?.privateEnvNames?.includes(name) ||
    /(?:^|_)(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|SECRET|PASSWORD|TOKEN)$/i.test(
      name,
    )
    ? { masked: true }
    : value;
}

export interface ResolvedThreadEnvironmentEntry {
  name: string;
  source:
    | "shell"
    | { plugin: string }
    | { core: "machine-git" | "machine-environment" | "project-environment" };
  value: string | { masked: true };
  reason?: string;
}

export interface DroppedThreadEnvironmentContribution {
  name: string;
  plugin: string;
}

interface ResolveThreadEnvironmentArgs extends ThreadShellEnvironmentArgs {
  bridgeLaunch?: Pick<AgentRuntimeBridgeLaunch, "pluginId" | "privateEnvNames">;
  baseShellEnv: AgentRuntimeShellEnvironment | undefined;
  contributedEnv: readonly AgentRuntimeContributedEnvEntry[];
}

export function resolveThreadEnvironment(args: ResolveThreadEnvironmentArgs): {
  droppedContributions: DroppedThreadEnvironmentContribution[];
  envVars: Record<string, string>;
  entries: ResolvedThreadEnvironmentEntry[];
} {
  const envVars = buildThreadShellEnvironment(args);
  for (const name of args.bridgeLaunch?.privateEnvNames ?? [])
    delete envVars[name];
  const droppedContributions: DroppedThreadEnvironmentContribution[] = [];
  const entries: ResolvedThreadEnvironmentEntry[] = Object.entries(envVars).map(
    ([name, value]) => ({
      name,
      source: "shell",
      value: maskDiagnosticValue(name, value, args.bridgeLaunch),
    }),
  );
  for (const contribution of args.contributedEnv) {
    if (!acceptContribution(contribution, args.bridgeLaunch)) continue;
    const value = resolveContributedEnvValue(contribution, args.baseShellEnv);
    if (value === null) {
      entries.push({
        name: contribution.name,
        source: contribution.source,
        value: { masked: true },
        reason: `${contribution.reason} (dropped: no BB_SERVER_URL)`,
      });
      droppedContributions.push({
        name: contribution.name,
        plugin:
          "plugin" in contribution.source
            ? contribution.source.plugin
            : contribution.source.core,
      });
      continue;
    }
    envVars[contribution.name] = value;
    const existingIndex = entries.findIndex(
      (entry) => entry.name === contribution.name,
    );
    if (existingIndex !== -1) entries.splice(existingIndex, 1);
    entries.push({
      name: contribution.name,
      source: contribution.source,
      value:
        "core" in contribution.source
          ? { masked: true }
          : maskDiagnosticValue(contribution.name, value, args.bridgeLaunch),
      reason: contribution.reason,
    });
  }
  return { droppedContributions, envVars, entries };
}
