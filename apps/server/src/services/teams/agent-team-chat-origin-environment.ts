import type {
  EnvironmentArgs,
  ProviderEnvironmentArgs,
} from "@bb/server-contract";
import type { ThreadProvisionEnvironmentIntent } from "@bb/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID } from "../environments/environment-provider-ids.js";
import {
  getEnvironmentProvider,
  listEnvironmentCompositions,
} from "../plugins/plugin-environment-provider-registry.js";
import { resolveStableThreadRequestEnvironment } from "../threads/thread-request-eligibility.js";
import {
  checkoutProviderInputs,
  requireEnvironmentPlacementHost,
  worktreeProviderInputs,
} from "../threads/thread-environment-placement.js";

type PlacementDeps = LoggedPendingInteractionWorkSessionDeps;

export function freezeAgentTeamChatEnvironment(
  deps: PlacementDeps,
  args: {
    projectId: string;
    environment: EnvironmentArgs | ProviderEnvironmentArgs;
  },
): {
  environmentId: string | null;
  hostId: string;
  environmentIntent: ThreadProvisionEnvironmentIntent;
} {
  if (args.environment.type === "provider") {
    const requested = args.environment;
    const composition = listEnvironmentCompositions().find(
      (record) => record.composition.id === requested.environmentProviderId,
    )?.composition;
    const providerId =
      composition?.environmentProviderId ?? requested.environmentProviderId;
    if (getEnvironmentProvider(providerId) === undefined)
      throw new ApiError(
        400,
        "invalid_request",
        "Unknown environment provider",
      );
    if (
      composition !== undefined &&
      requested.machine !== undefined &&
      (requested.machine.type !== "new" ||
        requested.machine.machineProviderId !== composition.machineProviderId)
    )
      throw new ApiError(
        400,
        "invalid_request",
        "The selected environment composition requires its configured machine provider",
      );
    const machine =
      requested.machine ??
      (composition === undefined
        ? undefined
        : {
            type: "new" as const,
            machineProviderId: composition.machineProviderId,
            inputs: null,
          });
    if (machine === undefined)
      throw new ApiError(
        400,
        "invalid_request",
        "The environment provider requires a machine selection",
      );
    if (machine.type !== "existing")
      throw new ApiError(
        409,
        "agent_team_placement_unsupported",
        "Team chat creation requires an existing machine",
      );
    requireEnvironmentPlacementHost(deps, machine.hostId);
    return {
      environmentId: null,
      hostId: machine.hostId,
      environmentIntent: {
        type: "provider",
        environmentProviderId: providerId,
        machine,
        inputs: requested.inputs,
        selectionResolved: false,
      },
    };
  }
  const resolved = resolveStableThreadRequestEnvironment(deps, {
    projectId: args.projectId,
    environment: args.environment,
  });
  if (resolved.type === "reuse") {
    if (
      (resolved.environment.status !== "ready" &&
        resolved.environment.status !== "provisioning") ||
      resolved.environment.teardownStatus !== null ||
      (resolved.environment.status === "ready" && !resolved.environment.path)
    )
      throw new ApiError(
        409,
        "environment_not_ready",
        "The selected environment is not ready",
      );
    return {
      environmentId: resolved.environment.id,
      hostId: resolved.environment.hostId,
      environmentIntent: {
        type: "reuse",
        environmentId: resolved.environment.id,
      },
    };
  }
  const hostId = resolved.hostId;
  requireEnvironmentPlacementHost(deps, hostId);
  const environmentIntent: ThreadProvisionEnvironmentIntent =
    resolved.type === "personal"
      ? {
          type: "provider",
          environmentProviderId:
            DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace,
          machine: { type: "existing", hostId },
          inputs: null,
          selectionResolved: false,
        }
      : resolved.workspace.type !== "unmanaged"
        ? {
            type: "provider",
            environmentProviderId: DEFAULT_ENVIRONMENT_PROVIDER_ID.gitWorktree,
            machine: { type: "existing", hostId },
            inputs: worktreeProviderInputs(resolved.workspace.baseBranch),
            selectionResolved: false,
          }
        : {
            type: "provider",
            environmentProviderId:
              DEFAULT_ENVIRONMENT_PROVIDER_ID.projectCheckout,
            machine: { type: "existing", hostId },
            inputs: checkoutProviderInputs(
              resolved.unmanagedPath!,
              resolved.workspace.branch,
            ),
            selectionResolved: false,
          };
  if (
    getEnvironmentProvider(environmentIntent.environmentProviderId) ===
    undefined
  )
    throw new ApiError(
      409,
      "environment_provider_rejected",
      "The selected environment provider is unavailable",
    );
  return { environmentId: null, hostId, environmentIntent };
}
