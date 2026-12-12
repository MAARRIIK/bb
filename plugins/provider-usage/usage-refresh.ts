import type { UsageRequest } from "./server.js";
import type { UsageObservation } from "./quota-observation-contract.js";
import type { UsageMachine, UsageProvider } from "./usage-schema.js";

export interface QuotaRefreshTarget {
  machineId: string;
  pluginId: string;
  resource: UsageObservation["resource"];
}

export function quotaRefreshTarget(
  machineId: string,
  account: UsageProvider,
): QuotaRefreshTarget | undefined {
  const observation = account.quotaObservation;
  return observation === undefined
    ? undefined
    : {
        machineId,
        pluginId: account.source.pluginId,
        resource: {
          ...observation.resource,
          scope: { ...observation.resource.scope },
        },
      };
}

function matches(account: UsageProvider, target: QuotaRefreshTarget): boolean {
  const resource = account.quotaObservation?.resource;
  return (
    account.source.pluginId === target.pluginId &&
    resource !== undefined &&
    resource.id === target.resource.id &&
    resource.providerId === target.resource.providerId &&
    account.providerId === target.resource.providerId &&
    resource.accountKey === target.resource.accountKey &&
    JSON.stringify(resource.scope) === JSON.stringify(target.resource.scope)
  );
}

export function currentQuotaTarget(
  machines: UsageMachine[],
  target: QuotaRefreshTarget,
): boolean {
  return machines.some(
    (machine) =>
      machine.id === target.machineId &&
      machine.status === "connected" &&
      machine.providers.some(
        (account) =>
          matches(account, target) && account.refreshSupported === true,
      ),
  );
}

export function quotaRefreshRequest(target: QuotaRefreshTarget): UsageRequest {
  return {
    force: true,
    machineIds: [target.machineId],
    maxAgeMs: 0,
    providerIds: [target.resource.providerId],
    expectedTargets: [
      {
        machineId: target.machineId,
        pluginId: target.pluginId,
        resourceId: target.resource.id,
        providerId: target.resource.providerId,
        accountKey: target.resource.accountKey,
      },
    ],
    resourceRefs: [
      { pluginId: target.pluginId, resourceId: target.resource.id },
    ],
  };
}

export function mergeQuotaRefresh(
  machines: UsageMachine[],
  target: QuotaRefreshTarget,
  response: UsageMachine[] | null,
): UsageMachine[] {
  if (!currentQuotaTarget(machines, target)) return machines;
  const incoming = response
    ?.find((machine) => machine.id === target.machineId)
    ?.providers.find((account) => matches(account, target));
  return machines.map((machine) =>
    machine.id !== target.machineId
      ? machine
      : {
          ...machine,
          providers: machine.providers.map((account) =>
            !matches(account, target)
              ? account
              : incoming === undefined
                ? {
                    ...account,
                    refreshError:
                      response === null
                        ? "Quota could not be refreshed."
                        : "Quota response did not match the selected account.",
                  }
                : {
                    ...account,
                    quotaObservation: incoming.quotaObservation,
                    observedAt: incoming.observedAt,
                    refreshError: incoming.refreshError,
                    refreshSupported: incoming.refreshSupported,
                  },
          ),
        },
  );
}
