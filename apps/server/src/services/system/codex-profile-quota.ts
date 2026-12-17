import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  listPublicHosts,
  getProviderAccountBindingSnapshot,
  getProviderAccountProfileAuthCaptureFence,
  listProviderAccountRegistry,
} from "@bb/db";
import {
  quotaSnapshotSchema,
  type ProviderAccountBindingSnapshot,
  type QuotaSnapshot,
} from "@bb/domain";
import { callHostOnlineRpc } from "../hosts/online-rpc.js";
import { requireBridgeLaunchForProviderId } from "./provider-bridge-launch.js";
import type { AppDeps } from "../../types.js";
type Candidate = {
  entry: ReturnType<typeof listProviderAccountRegistry>[number];
  binding: ProviderAccountBindingSnapshot;
  generation: number;
  key: string;
  sessionId: string;
};
export function codexProfileQuotaReader(deps: AppDeps) {
  const cache = new Map<
    string,
    { until: number; promise: Promise<QuotaSnapshot> }
  >();
  function verify(binding: ProviderAccountBindingSnapshot, sessionId: string) {
    const scope = { hostId: binding.hostId, providerId: "codex" };
    if (
      !sessionId ||
      deps.hub.getDaemonSessionIdForHost(scope.hostId) !== sessionId ||
      binding.providerId !== "codex" ||
      binding.identity.profile.kind !== "registered"
    )
      throw Error("Profile unavailable");
    const current = getProviderAccountBindingSnapshot(
      deps.db,
      binding.bindingId,
      scope,
    );
    if (!isDeepStrictEqual(current, binding)) throw Error("Profile changed");
    return getProviderAccountProfileAuthCaptureFence(deps.db, {
      ...scope,
      profileId: binding.identity.profile.profileId,
    }).generation;
  }
  async function collect(
    binding: ProviderAccountBindingSnapshot,
    sessionId: string,
  ) {
    const bridgeLaunch = requireBridgeLaunchForProviderId(deps, "codex");
    const response = await callHostOnlineRpc(deps, {
      hostId: binding.hostId,
      expectedSessionId: sessionId,
      timeoutMs: 30000,
      command: {
        type: "provider.usage",
        providerId: "codex",
        bridgeLaunch,
        profileBinding: binding,
      },
    });
    if (
      !response.supported ||
      response.usage.status !== "ok" ||
      !isDeepStrictEqual(response.accountIdentity, binding.identity)
    )
      throw Error("Usage not confirmed");
    const { windows, observedAt } = response.usage;
    if (
      typeof observedAt !== "number" ||
      !Number.isSafeInteger(observedAt) ||
      Math.abs(Date.now() - observedAt) > 120000 ||
      windows.length < 1 ||
      windows.length > 2 ||
      new Set(windows.map((w) => w.kind)).size !== windows.length
    )
      throw Error("Invalid observation");
    const hostId = binding.hostId;
    const content = {
      schemaVersion: 1,
      target: {
        machineId: hostId,
        pluginId: "provider-codex",
        providerId: "codex",
        resourceId: JSON.stringify([hostId, "codex", binding.bindingId]),
        accountKey: "codex-profile:" + binding.bindingId,
      },
      label: "Codex",
      sourceLabel: "Codex",
      quotaOwnerKey: JSON.stringify(["codex", hostId, binding.bindingId]),
      observedAt,
      status: "observed",
      refreshSupported: false,
      refreshError: null,
      windows: windows.map((w) => {
        if (
          (w.kind !== "five-hour" && w.kind !== "weekly") ||
          w.durationSeconds !== (w.kind === "weekly" ? 604800 : 18000) ||
          !Number.isFinite(w.usedPercent) ||
          w.usedPercent < 0 ||
          w.usedPercent > 100
        )
          throw Error("Invalid quota");
        return {
          id: w.kind,
          kind: w.kind,
          model: null,
          durationSeconds: w.durationSeconds,
          state: "known",
          usedPercent: w.usedPercent,
          resetsAt: w.resetsAt,
          observedAt,
          utilizationObservedAt: observedAt,
          utilizationPrecision: "exact-provider",
          measurementSource: "usage",
          utilizationSource: "usage",
        };
      }),
    };
    return quotaSnapshotSchema.parse({
      ...content,
      snapshotId: createHash("sha256")
        .update(JSON.stringify(content))
        .digest("hex"),
    });
  }
  return async function readProfiles(signal: AbortSignal) {
    const list: Candidate[] = [];
    if (
      deps.providerRegistry.disabledProviderIds().has("codex") ||
      !deps.providerRegistry.get("codex")?.info.available
    )
      return [];
    for (const [key, item] of cache)
      if (item.until <= Date.now()) cache.delete(key);
    for (const host of listPublicHosts(deps.db)) {
      const hostId = host.id,
        sessionId = deps.hub.getDaemonSessionIdForHost(hostId);
      if (!sessionId) continue;
      const scope = { hostId, providerId: "codex" };
      for (const entry of listProviderAccountRegistry(deps.db, scope)) {
        if (
          entry.identity.profile.kind !== "registered" ||
          entry.removedAt !== null ||
          entry.revokedAt !== null
        )
          continue;
        try {
          const binding = getProviderAccountBindingSnapshot(
            deps.db,
            entry.id,
            scope,
          );
          const generation = verify(binding, sessionId);
          const key = JSON.stringify([
            hostId,
            sessionId,
            binding.bindingId,
            binding.revision,
            generation,
            binding.identity.profile.fingerprint,
          ]);
          list.push({ entry, binding, generation, key, sessionId });
        } catch {
          continue;
        }
      }
    }
    let index = 0;
    const results: (Candidate & { snapshot: QuotaSnapshot })[] = [];
    async function next() {
      while (index < list.length && !signal.aborted) {
        const row = list[index++]!;
        const { key, binding, sessionId, generation } = row;
        try {
          if (verify(binding, sessionId) !== generation) continue;
          let item = cache.get(key);
          if (!item || item.until <= Date.now()) {
            item = {
              until: Date.now() + 60000,
              promise: collect(binding, sessionId),
            };
            cache.set(key, item);
            item.promise.catch(() => {
              if (cache.get(key) === item) cache.delete(key);
            });
          }
          const snapshot = await item.promise;
          if (
            snapshot.windows.some(
              (w) => w.resetsAt && Date.parse(w.resetsAt) <= Date.now(),
            )
          )
            cache.delete(key);
          results.push({ ...row, snapshot });
        } catch {
          continue;
        }
      }
    }
    await Promise.all([next(), next()]);
    return results.flatMap(
      ({ entry, binding, sessionId, generation, snapshot }) => {
        try {
          if (signal.aborted || verify(binding, sessionId) !== generation)
            return [];
          return [
            {
              snapshot,
              link: {
                accountRef: entry.id,
                revision: entry.revision,
                snapshotId: snapshot.snapshotId,
                label: entry.displayName,
              },
            },
          ];
        } catch {
          return [];
        }
      },
    );
  };
}
