import {
  normalizeUsageMeasurement,
  selectUsageResources,
} from "./usage-normalization.js";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod/mini";
import {
  usageSnapshotSchema,
  type ProviderUsage,
  type UsageMachine,
  type UsageProvider,
  type UsageSnapshot,
} from "./usage-schema.js";

import {
  usageListMethod,
  usageFetchMethod,
  type UsageResourceList,
  type UsageMeasurement,
  usageSourceRpcContract,
  type UsageResource as Resource,
} from "./usage-source-contract.js";

import {
  usageObservationMethod,
  usageObservationSchema,
  type UsageObservation,
} from "./quota-observation-contract.js";

interface SourceResult {
  pluginId: string;
  displayName: string;
  label: string | null;
  resources: UsageResourceList["resources"];
  error: string | null;
  observationSupported: boolean;
  refreshSupported: boolean | null;
  methodsKnown: boolean;
}

type CachedUsage =
  | { kind: "legacy"; value: UsageMeasurement; loadedAt: number }
  | { kind: "observation"; value: UsageObservation; loadedAt: number };

function sameResourceIdentity(
  listed: UsageResourceList["resources"][number],
  observed: UsageObservation["resource"],
): boolean {
  return (
    listed.id === observed.id &&
    listed.providerId === observed.providerId &&
    listed.accountKey === observed.accountKey &&
    JSON.stringify(listed.scope) === JSON.stringify(observed.scope)
  );
}

const TINT_COLOR_PATTERN =
  /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\([-+.%\w\s,/]*\)|[a-z]{3,20})$/iu;

export const providerUsageRpcContract = defineRpcContract({
  getUsage: {
    input: z.strictObject({
      force: z.boolean(),
      machineIds: z.nullable(z.array(z.string().check(z.minLength(1)))),
      providerIds: z.array(z.string().check(z.minLength(1))),
      maxAgeMs: z.number().check(z.int(), z.nonnegative()),
      inventoryOnly: z.optional(z.boolean()),
      cachedObservations: z.optional(z.boolean()),
      liveInventory: z.optional(z.boolean()),
      expectedTargets: z.optional(z.array(z.strictObject({machineId:z.string(),pluginId:z.string(),resourceId:z.string(),providerId:z.string(),accountKey:z.nullable(z.string())}))),
      resourceRefs: z.optional(
        z
          .array(
            z.strictObject({
              pluginId: z.string().check(z.minLength(1)),
              resourceId: z.string().check(z.minLength(1)),
            }),
          )
          .check(z.minLength(1)),
      ),
    }),
    output: usageSnapshotSchema,
  },
});

export type UsageRequest = z.infer<
  typeof providerUsageRpcContract.getUsage.input
>;
function normalizedTint(
  tint: { light: string; dark: string } | undefined,
): { light: string; dark: string } | null {
  if (
    tint === undefined ||
    !TINT_COLOR_PATTERN.test(tint.light.trim()) ||
    !TINT_COLOR_PATTERN.test(tint.dark.trim())
  ) {
    return null;
  }
  return { light: tint.light.trim(), dark: tint.dark.trim() };
}

function normalizedUsage(
  usage: Resource["usage"] | undefined,
): ProviderUsage | null {
  if (usage === undefined) return null;
  switch (usage.status) {
    case "ok":
      return {
        status: "ok",
        accountEmail: usage.accountEmail || null,
        planLabel: usage.planLabel || null,
        windows: usage.windows.map((window) => ({
          id: window.id,
          kind: window.kind,
          ...(window.durationSeconds === undefined
            ? {}
            : { durationSeconds: window.durationSeconds }),
          label: window.label,
          model: window.model || null,
          usedPercent: window.usedPercent,
          resetsAt: window.resetsAt || null,
          cost: window.cost ?? null,
        })),
      };
    case "not_installed":
      return { status: "not_installed" };
    case "unauthenticated":
      return { status: "unauthenticated" };
    case "expired":
      return { status: "expired" };
    case "error":
      return {
        status: "error",
        message: usage.message || "Usage could not be collected.",
      };
  }
}

type Provider = Awaited<
  ReturnType<BbPluginApi["sdk"]["providers"]["list"]>
>[number];

function normalizedProvider(
  provider: Pick<
    Provider,
    "id" | "displayName" | "logoUrl" | "icon" | "strings"
  >,
  usage: Resource["usage"] | undefined,
): Omit<UsageProvider, "source" | "observedAt"> {
  return {
    id: provider.id,
    providerId: provider.id,
    accountLabel: null,
    displayName: provider.displayName,
    logoUrl: provider.logoUrl,
    icon: provider.icon ?? null,
    strings: { iconTint: normalizedTint(provider.strings?.iconTint) },
    signInHint:
      provider.strings?.signInHint ??
      "Sign in to " + provider.displayName + ", then reload usage.",
    expiredHint:
      provider.strings?.expiredHint ??
      "Your " +
        provider.displayName +
        " session expired. Sign in again, then reload usage.",
    usage: normalizedUsage(usage),
  };
}

function resourceProvider(
  resource: UsageResourceList["resources"][number],
  cached: CachedUsage | undefined,
  source: Pick<
    SourceResult,
    "pluginId" | "displayName" | "observationSupported" | "refreshSupported"
  >,
  providers: Provider[],
): UsageProvider {
  const metadata = providers.find(
    (provider) => provider.id === resource.providerId,
  );
  const measurement =
    !source.observationSupported && cached?.kind === "legacy"
      ? cached.value
      : undefined;
  const observation =
    source.observationSupported &&
    cached?.kind === "observation" &&
    sameResourceIdentity(resource, cached.value.resource)
      ? cached.value
      : undefined;
  return {
    ...normalizedProvider(
      metadata ?? {
        id: resource.providerId,
        displayName: resource.providerId,
        logoUrl: null,
      },
      measurement?.usage,
    ),
    ...(resource.scope.kind === "shared"
      ? {
          signInHint:
            "Sign in to this account in the source plugin’s settings, then reload usage.",
          expiredHint:
            "This account’s session expired. Sign in again in the source plugin’s settings, then reload usage.",
        }
      : {}),
    id: `${source.pluginId}:${resource.id}`,
    source: { pluginId: source.pluginId, displayName: source.displayName },
    resourceIdentity: {resourceId: resource.id, accountKey: observation?.resource.accountKey ?? measurement?.accountKey ?? resource.accountKey ?? null, scope: resource.scope.kind},
    observedAt: observation?.observedAt ?? measurement?.observedAt ?? null,
    ...(observation === undefined ? {} : { quotaObservation: observation }),
    ...(source.observationSupported && source.refreshSupported !== null
      ? { refreshSupported: resource.accountKey != null && source.refreshSupported }
      : {}),
    accountLabel:
      resource.scope.kind === "shared"
        ? (observation?.resource.label ??
          measurement?.usage.accountEmail ??
          resource.label)
        : null,
  };
}

export default function providerUsagePlugin(bb: BbPluginApi): void {
  const inventories = new Map<string, SourceResult>();
  const measurements = new Map<string, CachedUsage>();
  const failures = new Map<string, string>();
  type ReadContext = {
    pluginId: string;
    resource: UsageResourceList["resources"][number];
    observation: boolean;
    job?: { force: boolean; promise: Promise<string | undefined> };
  };
  const contexts = new Map<string, ReadContext>();
  const publications = new Map<string, number>();
  let requestOrdinal = 0;
  let rosterOrdinal = 0;
  let roster = new Set<string>();
  const keyOf = (pluginId: string, resourceId: string) =>
    JSON.stringify([pluginId, resourceId]);
  const currentContext = (context: ReadContext): boolean =>
    contexts.get(keyOf(context.pluginId, context.resource.id)) === context;
  const retireContext = (key: string): void => {
    contexts.delete(key);
    measurements.delete(key);
    failures.delete(key);
  };
  const publishSource = (ordinal: number, source: SourceResult): void => {
    if (
      ordinal < rosterOrdinal ||
      ordinal < (publications.get(source.pluginId) ?? 0) ||
      !roster.has(source.pluginId)
    )
      return;
    publications.set(source.pluginId, ordinal);
    inventories.set(source.pluginId, source);
    for (const [key, context] of contexts) {
      if (context.pluginId !== source.pluginId) continue;
      const listed = source.resources.find(
        (resource) => resource.id === context.resource.id,
      );
      const cached = measurements.get(key);
      const identified =
        listed && !context.observation && !source.observationSupported &&
        context.resource.accountKey == null && listed.accountKey != null &&
        cached?.kind === "legacy" && cached.value.usage.status === "ok" &&
        cached.value.accountKey === listed.accountKey &&
        sameResourceIdentity(listed, { ...context.resource, accountKey: listed.accountKey });
      if (
        listed === undefined ||
        context.observation !== source.observationSupported ||
        !sameResourceIdentity(listed, context.resource)
      ) {
        retireContext(key);
        if (identified && cached) measurements.set(key, cached);
      }
    }
    for (const resource of source.resources) {
      const key = keyOf(source.pluginId, resource.id);
      if (!contexts.has(key))
        contexts.set(key, {
          pluginId: source.pluginId,
          resource,
          observation: source.observationSupported,
        });
    }
  };
  const readResource = async (
    context: ReadContext,
    force: boolean,
  ): Promise<string | undefined> => {
    if (!currentContext(context)) return;
    const running = context.job;
    if (running) {
      if (!force || running.force) return running.promise;
      await running.promise;
      return readResource(context, force);
    }
    if (inventories.get(context.pluginId)?.methodsKnown !== true) return;
    const key = keyOf(context.pluginId, context.resource.id);
    const job = {
      force,
      promise: Promise.resolve<string | undefined>(undefined),
    };
    const publish = (value: CachedUsage | undefined, error?: string): void => {
      if (!currentContext(context) || context.job !== job) return;
      if (value !== undefined) measurements.set(key, value);
      if (error === undefined) failures.delete(key);
      else failures.set(key, error);
    };
    job.promise = Promise.resolve().then(async () => {
      let actionError: string | undefined;
      try {
        if (
          !currentContext(context) ||
          inventories.get(context.pluginId)?.methodsKnown !== true
        )
          return;
        if (context.observation) {
          if (force) {
            const current = inventories.get(context.pluginId);
            if (context.resource.accountKey == null) {
              actionError = "This source does not support refreshing quota.";
            } else if (
              current?.refreshSupported === true &&
              current.error === null
            ) {
              try {
                const raw = await bb.sdk.plugins.callRpc({
                  pluginId: context.pluginId,
                  method: usageFetchMethod,
                  input: { resourceId: context.resource.id, refresh: true },
                  outputSchema: usageSourceRpcContract[usageFetchMethod].output,
                  signal: AbortSignal.timeout(45_000),
                });
                if (normalizeUsageMeasurement(raw).usage.status === "error")
                  actionError = "Usage could not be refreshed.";
              } catch {
                actionError = "Usage could not be refreshed.";
              }
            } else {
              actionError =
                current?.refreshSupported === false
                  ? "This source does not support refreshing quota."
                  : "Usage methods could not be discovered.";
            }
          }
          if (
            !currentContext(context) ||
            inventories.get(context.pluginId)?.methodsKnown !== true
          )
            return;
          const value = await bb.sdk.plugins.callRpc({
            pluginId: context.pluginId,
            method: usageObservationMethod,
            input: { resourceId: context.resource.id },
            outputSchema: usageObservationSchema,
            signal: AbortSignal.timeout(45_000),
          });
          if (!sameResourceIdentity(context.resource, value.resource))
            publish(
              undefined,
              "Usage observation identity did not match the listed account.",
            );
          else publish({ kind: "observation", value, loadedAt: Date.now() });
        } else {
          const raw = await bb.sdk.plugins.callRpc({
            pluginId: context.pluginId,
            method: usageFetchMethod,
            input: { resourceId: context.resource.id, refresh: force },
            outputSchema: usageSourceRpcContract[usageFetchMethod].output,
            signal: AbortSignal.timeout(45_000),
          });
          const value = normalizeUsageMeasurement(raw);
          if (
            context.resource.accountKey != null &&
            value.accountKey !== context.resource.accountKey &&
            (value.accountKey !== null || value.usage.status === "ok")
          )
            publish(
              undefined,
              "Usage measurement identity did not match the listed account.",
            );
          else if (value.usage.status === "error")
            publish(
              undefined,
              value.usage.message || "Usage could not be refreshed.",
            );
          else publish({ kind: "legacy", value, loadedAt: Date.now() });
        }
      } catch {
        publish(
          undefined,
          context.observation
            ? "Usage observation could not be read."
            : "Usage could not be refreshed.",
        );
      } finally {
        if (context.job === job) delete context.job;
      }
      return actionError;
    });
    context.job = job;
    return job.promise;
  };
  const readUsage = async (request: UsageRequest): Promise<UsageSnapshot> => {
    const ordinal = ++requestOrdinal;
    const actionErrors = new Map<ReadContext, string>();
    const hostId = request.machineIds?.find((id) => !id.startsWith("source:"));
    const [
      hosts,
      sources,
      providers,
      config,
      observationMethods,
      refreshMethods,
    ] = await Promise.all([
      bb.sdk.hosts
        .list()
        .then((hosts) => hosts.filter((host) => host.type !== "ephemeral")),
      bb.sdk.plugins.experimental_discoverRpc({ method: usageListMethod }),
      bb.sdk.providers
        .list(
          hostId === undefined
            ? { capability: "usage" }
            : { capability: "usage", hostId },
        )
        .catch(() => []),
      bb.sdk.system.config().catch(() => null),
      bb.sdk.plugins
        .experimental_discoverRpc({ method: usageObservationMethod })
        .catch(() => null),
      bb.sdk.plugins
        .experimental_discoverRpc({ method: usageFetchMethod })
        .catch(() => null),
    ]);
    hosts.sort(
      (a, b) =>
        Number(b.id === config?.primaryHostId) -
        Number(a.id === config?.primaryHostId),
    );
    if (ordinal >= rosterOrdinal) {
      rosterOrdinal = ordinal;
      roster = new Set(sources.map((source) => source.pluginId));
      for (const id of inventories.keys()) {
        if (roster.has(id)) continue;
        inventories.delete(id);
        publications.delete(id);
        for (const [key, context] of contexts)
          if (context.pluginId === id) retireContext(key);
      }
    }
    for (let offset = 0; offset < sources.length; offset += 3) {
      await Promise.all(
        sources.slice(offset, offset + 3).map(async (source) => {
          if (ordinal < rosterOrdinal || !roster.has(source.pluginId)) return;
          let inventory: UsageResourceList | undefined;
          try {
            inventory = await bb.sdk.plugins.callRpc({
              pluginId: source.pluginId,
              method: usageListMethod,
              input: {},
              outputSchema: usageSourceRpcContract[usageListMethod].output,
              signal: AbortSignal.timeout(45_000),
            });
          } catch {
            inventory = undefined;
          }
          const previous = inventories.get(source.pluginId);
          publishSource(ordinal, {
            pluginId: source.pluginId,
            displayName: source.displayName,
            label:
              inventory === undefined
                ? (previous?.label ?? null)
                : (inventory.label ?? null),
            resources: inventory?.resources ?? previous?.resources ?? [],
            error:
              inventory === undefined
                ? "Usage resources could not be listed."
                : observationMethods === null
                  ? "Usage methods could not be discovered."
                  : null,
            observationSupported:
              observationMethods === null
                ? (previous?.observationSupported ?? false)
                : observationMethods.some(
                    (method) =>
                      method.method === usageObservationMethod &&
                      method.pluginId === source.pluginId,
                  ),
            refreshSupported:
              refreshMethods === null
                ? null
                : refreshMethods.some(
                    (method) =>
                      method.method === usageFetchMethod &&
                      method.pluginId === source.pluginId,
                  ),
            methodsKnown: observationMethods !== null,
          });
        }),
      );
    }
    const eligible = [...inventories.values()].flatMap((source) =>
      source.resources
        .filter((resource) => {
          const machineId =
            resource.scope.kind === "shared"
              ? `source:${source.pluginId}`
              : resource.scope.hostId;
          return (
            (((request.cachedObservations || (request.liveInventory && !request.force)) && request.providerIds.length === 0) ||
              request.providerIds.includes(resource.providerId)) &&
            (request.machineIds === null ||
              request.machineIds.includes(machineId)) &&
            (resource.scope.kind === "shared" ||
              hosts.some(
                (host) =>
                  resource.scope.kind === "host" &&
                  host.id === resource.scope.hostId &&
                  host.status === "connected",
              ))
          );
        })
        .map((resource) => ({
          source,
          resource,
          context: contexts.get(keyOf(source.pluginId, resource.id)),
        })),
    );
    const requestedKeys =
      request.resourceRefs === undefined
        ? undefined
        : new Set(
            request.resourceRefs.map((ref) =>
              keyOf(ref.pluginId, ref.resourceId),
            ),
          );
    if (
      requestedKeys !== undefined &&
      (requestedKeys.size !== request.resourceRefs?.length ||
        [...requestedKeys].some(
          (key) =>
            !eligible.some(
              ({ source, resource, context }) =>
                keyOf(source.pluginId, resource.id) === key &&
                source.error === null &&
                source.methodsKnown &&
                context !== undefined &&
                currentContext(context),
            ),
        ))
    )
      throw new Error(
        "Requested usage resources do not match the current inventory and filters.",
      );
    const selected =
      requestedKeys === undefined
        ? eligible
        : eligible.filter(({ source, resource }) =>
            requestedKeys.has(keyOf(source.pluginId, resource.id)),
          );
    if (request.expectedTargets !== undefined) {
      const expected = new Map(
        request.expectedTargets.map((target) => [
          keyOf(target.pluginId, target.resourceId),
          target,
        ]),
      );
      if (
        expected.size !== request.expectedTargets.length ||
        expected.size !== selected.length ||
        selected.some(({ source, resource }) => {
          const key = keyOf(source.pluginId, resource.id);
          const target = expected.get(key);
          const cached = measurements.get(key);
          const accountKey =
            !source.observationSupported && cached?.kind === "legacy"
              ? cached.value.accountKey
              : resource.accountKey;
          const machineId =
            resource.scope.kind === "shared"
              ? `source:${source.pluginId}`
              : resource.scope.hostId;
          return (
            !target ||
            target.machineId !== machineId ||
            target.providerId !== resource.providerId ||
            target.accountKey !== accountKey
          );
        })
      )
        throw new Error("Selected quota account changed before refresh.");
    }
    for (let offset = 0; !request.inventoryOnly && offset < selected.length; offset += 3) {
      await Promise.all(
        selected
          .slice(offset, offset + 3)
          .map(async ({ source, resource, context }) => {
            const key = keyOf(source.pluginId, resource.id);
            if (
              context === undefined ||
              !currentContext(context) ||
              !source.methodsKnown
            )
              return;
            const cached = measurements.get(key);
            if (request.cachedObservations) {
              if (context.observation && source.error === null)
                await readResource(context, false);
              return;
            }
            if (context.observation) {
              if (
                source.error === null &&
                (request.force ||
                  cached?.kind !== "observation" ||
                  Date.now() - cached.loadedAt >= request.maxAgeMs)
              ) {
                const actionError = await readResource(
                  context,
                  request.force && requestedKeys !== undefined,
                );
                if (
                  request.force &&
                  requestedKeys !== undefined &&
                  actionError !== undefined &&
                  currentContext(context)
                )
                  actionErrors.set(context, actionError);
              }
              if (
                request.force &&
                requestedKeys === undefined &&
                currentContext(context)
              ) {
                const current = inventories.get(source.pluginId);
                actionErrors.set(
                  context,
                  current?.refreshSupported === false
                    ? "This source does not support refreshing quota."
                    : "Choose an account to refresh quota.",
                );
              }
              return;
            }
            if (
              !request.force &&
              cached?.kind === "legacy" &&
              Date.now() - cached.loadedAt < request.maxAgeMs
            )
              return;
            await readResource(context, request.force);
          }),
      );
    }
    if (
      requestedKeys !== undefined &&
      selected.some(
        ({ context }) => context === undefined || !currentContext(context),
      )
    )
      throw new Error("Requested usage resources changed while reading usage.");
    const machines: UsageMachine[] = hosts.map((host) => ({
      id: host.id,
      displayName: host.name,
      status: host.status,
      providers: [],
      error: null,
    }));
    const candidates: Array<{
      source: SourceResult;
      resource: UsageResourceList["resources"][number];
      machineId: string;
    }> = [];
    for (const source of inventories.values()) {
      const hasShared =
        source.label !== null ||
        source.resources.some((resource) => resource.scope.kind === "shared");
      if (hasShared || (source.error !== null && source.resources.length === 0))
        machines.push({
          id: `source:${source.pluginId}`,
          displayName:
            source.label ??
            sources.find((item) => item.pluginId === source.pluginId)
              ?.displayName ??
            source.pluginId,
          status: "connected",
          providers: [],
          error: source.error,
        });
      for (const resource of source.resources) {
        if (
          requestedKeys !== undefined &&
          !requestedKeys.has(keyOf(source.pluginId, resource.id))
        )
          continue;
        const machineId =
          resource.scope.kind === "shared"
            ? `source:${source.pluginId}`
            : resource.scope.hostId;
        candidates.push({ source, resource, machineId });
      }
    }
    const identify = ({source,resource}: (typeof candidates)[number]) => ({
      ...resource,accountKey:(()=>{const cached=measurements.get(keyOf(source.pluginId,resource.id));return !source.observationSupported&&cached?.kind==="legacy"?cached.value.accountKey:resource.accountKey;})(),
    });
    const visible = request.machineIds===null ? selectUsageResources(candidates,identify) : machines.flatMap(machine=>selectUsageResources(candidates.filter(candidate=>candidate.machineId===machine.id),identify));
    for (const machine of machines) {
      for (const { source, resource } of visible.filter(candidate=>candidate.machineId===machine.id)) {
        const key = keyOf(source.pluginId, resource.id);
        const cached = measurements.get(key);
        const provider = resourceProvider(resource, cached, source, providers);
        const context = contexts.get(key);
        const error =
          (context === undefined ? undefined : actionErrors.get(context)) ??
          failures.get(key) ??
          source.error;
        if (error !== null) {
          if (provider.quotaObservation !== undefined)
            provider.refreshError = error;
          else if (provider.usage === null)
            provider.usage = { status: "error", message: error };
          else provider.refreshError = error;
        }
        machine.providers.push(provider);
      }
    }
    const providerOrder = new Map(
      providers.map((provider, index) => [provider.id, index]),
    );
    for (const machine of machines)
      machine.providers.sort(
        (a, b) =>
          (providerOrder.get(a.providerId) ?? Number.MAX_SAFE_INTEGER) -
          (providerOrder.get(b.providerId) ?? Number.MAX_SAFE_INTEGER),
      );
    return { machines };
  };
  bb.rpc.register(providerUsageRpcContract, { getUsage: readUsage });
  const markDirty = () => {
    for (const value of measurements.values()) value.loadedAt = 0;
  };
  bb.events.on("thread.idle", markDirty);
  bb.events.on("thread.failed", markDirty);
}
