import { getAgentTeamThreadOwner } from "./agent-team-thread-ownership.js";
import type { JsonValue } from "@bb/domain";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";

export function applyAgentTeamRuntimePolicy(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  args: {
    threadId: string;
    providerId: string;
    providerOptions: Readonly<Record<string, JsonValue>>;
  },
): Readonly<Record<string, JsonValue>> {
  if (getAgentTeamThreadOwner(deps.db, args.threadId) === null)
    return args.providerOptions;
  const registration = deps.providerRegistry.get(args.providerId);
  if (
    args.providerId !== "codex" ||
    registration?.pluginId !== "provider-codex" ||
    registration.bridgeOptions.managedNativeSubagentsPolicy !== "disabled-v1"
  )
    throw new ApiError(
      409,
      "agent_team_native_policy_unsupported",
      "Managed team execution requires an adapter that enforces native subagent isolation",
    );
  return {
    ...args.providerOptions,
    providerSubagentsEnabled: false,
    managedNativeSubagentsDisabled: true,
  };
}
