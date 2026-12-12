import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { quotaSnapshotSchema, type QuotaSnapshot } from "@bb/domain";
import type { QuotaRead, QuotaInventory } from "@bb/server-contract";
import type { PluginService } from "../plugins/plugin-service.js";
import { ApiError } from "../../errors.js";
const text = z.string().min(1);
const windowSchema = z.object({
  id: text,
  model: text.nullable(),
  kind: z
    .enum(["five-hour", "daily", "weekly", "custom", "unknown"])
    .optional(),
  durationSeconds: z.number().int().positive().nullable().optional(),
  state: z.enum(["known", "unknown", "unsupported"]).optional(),
  usedPercent: z.number().nonnegative().nullable(),
  resetsAt: z.string().nullable(),
  observedAt: z.number().nullable().optional(),
  utilizationObservedAt: z.number().nullable().optional(),
  utilizationPrecision: z
    .enum(["exact-provider", "approximate", "unknown"])
    .optional(),
  measurementSource: z.enum(["header", "usage"]).nullable().optional(),
  utilizationSource: z.enum(["header", "usage"]).nullable().optional(),
});
const response = z.object({
  machines: z.array(
    z.object({
      id: text,
      status: z.enum(["connected", "disconnected"]),
      providers: z.array(
        z.object({
          providerId: text,
          displayName: text,
          accountLabel: text.nullable(),
          source: z.object({ pluginId: text, displayName: text }),
          resourceIdentity: z
            .object({
              resourceId: text,
              accountKey: text.nullable(),
              scope: z.enum(["host", "shared"]),
            })
            .optional(),
          observedAt: z.number().nullable(),
          refreshSupported: z.boolean().optional(),
          refreshError: z.string().optional(),
          quotaObservation: z
            .object({
              availability: z.enum([
                "observed",
                "never-observed",
                "unsupported",
              ]),
              refreshError: z.string().nullable().optional(),
              windows: z.array(windowSchema),
            })
            .optional(),
          usage: z
            .object({ status: text, windows: z.array(windowSchema).optional() })
            .nullable(),
        }),
      ),
    }),
  ),
});
export const quotaInventorySnapshots = response.transform(
  (value): QuotaSnapshot[] => {
    return value.machines.flatMap((machine) =>
      machine.providers.flatMap((provider) => {
        const resource = provider.resourceIdentity;
        if (!resource) return [];
        const observed = provider.quotaObservation;
        const windows = (
          observed?.windows ??
          provider.usage?.windows ??
          []
        ).map((window) => ({
          id: window.id,
          model: window.model,
          kind: window.kind ?? "unknown",
          durationSeconds: window.durationSeconds ?? null,
          state:
            window.state ?? (window.usedPercent === null ? "unknown" : "known"),
          usedPercent: window.usedPercent,
          utilizationPrecision: observed
            ? (window.utilizationPrecision ?? "unknown")
            : "approximate",
          observedAt: observed
            ? (window.observedAt ?? null)
            : provider.observedAt,
          utilizationObservedAt: observed
            ? (window.utilizationObservedAt ?? null)
            : null,
          utilizationSource: observed
            ? (window.utilizationSource ?? null)
            : "legacy",
          measurementSource: observed
            ? (window.measurementSource ?? null)
            : "legacy",
          resetsAt:
            window.resetsAt !== null &&
            Number.isFinite(Date.parse(window.resetsAt))
              ? new Date(window.resetsAt).toISOString()
              : null,
        }));
        const content = {
          schemaVersion: 1,
          target: {
            machineId: machine.id,
            pluginId: provider.source.pluginId,
            resourceId: resource.resourceId,
            providerId: provider.providerId,
            accountKey: resource.accountKey,
          },
          label: provider.accountLabel ?? provider.displayName,
          sourceLabel: provider.source.displayName,
          quotaOwnerKey:
            resource.accountKey === null
              ? null
              : JSON.stringify([provider.providerId, resource.accountKey]),
          observedAt: provider.observedAt,
          status: observed
            ? observed.availability === "unsupported"
              ? "unsupported"
              : observed.availability === "observed"
                ? "observed"
                : "unknown"
            : provider.usage?.status === "ok"
              ? "observed"
              : provider.usage === null
                ? "unknown"
                : "error",
          refreshSupported:
            machine.status === "connected" &&
            resource.accountKey !== null &&
            provider.refreshSupported === true,
          refreshError:
            provider.refreshError || observed?.refreshError
              ? "Usage refresh unavailable; last observation retained."
              : machine.status === "disconnected"
                ? "Machine disconnected; last observation retained."
                : null,
          windows,
        };
        return [
          quotaSnapshotSchema.parse({
            ...content,
            snapshotId: createHash("sha256")
              .update(JSON.stringify(content))
              .digest("hex"),
          }),
        ];
      }),
    );
  },
);
export function createQuotaReader(
  plugins: Pick<PluginService, "getRpcHandler" | "invokeRpcHandler">,
) {
  async function call(input: unknown, signal: AbortSignal) {
    const lookup = plugins.getRpcHandler("bb--provider-usage", "getUsage");
    if (lookup.outcome !== "found")
      throw new ApiError(
        503,
        "quota_source_unavailable",
        "Provider usage source unavailable",
      );
    const outcome = await plugins.invokeRpcHandler(
      lookup.owner,
      "getUsage",
      lookup.value,
      input,
      { kind: "client" },
      signal,
    );
    if (!outcome.ok)
      throw new ApiError(
        409,
        "quota_source_changed",
        "Usage source unavailable or selected resource changed",
      );
    return quotaInventorySnapshots.parse(outcome.result);
  }
  const base = {
    force: false,
    machineIds: null,
    providerIds: [],
    maxAgeMs: 300_000,
  };
  return {
    async inventory(
      signal: AbortSignal,
      cachedObservations = false,
      live = false,
    ): Promise<QuotaInventory> {
      try {
        return {
          availability: "ready",
          snapshots: await call(
            cachedObservations
              ? { ...base, cachedObservations: true, maxAgeMs: 0 }
              : live
                ? { ...base, liveInventory: true, maxAgeMs: 120_000 }
                : { ...base, inventoryOnly: true },
            signal,
          ),
        };
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.body.code === "quota_source_unavailable"
        )
          return { availability: "unavailable", snapshots: [] };
        throw error;
      }
    },
    async read(input: QuotaRead, signal: AbortSignal): Promise<QuotaSnapshot> {
      const selected = (await this.inventory(signal)).snapshots.find((item) =>
        isDeepStrictEqual(item.target, input.target),
      );
      if (!selected)
        throw new ApiError(
          409,
          "quota_target_changed",
          "Selected quota account is unavailable or changed",
        );
      if (input.refresh && !selected.refreshSupported)
        throw new ApiError(
          409,
          "quota_refresh_unsupported",
          "Exact-account refresh unsupported for this source",
        );
      const result = await call(
        {
          ...base,
          force: input.refresh,
          providerIds: [input.target.providerId],
          resourceRefs: [
            {
              pluginId: input.target.pluginId,
              resourceId: input.target.resourceId,
            },
          ],
          expectedTargets: [input.target],
        },
        signal,
      );
      const snapshot = result.find((item) =>
        isDeepStrictEqual(item.target, input.target),
      );
      if (!snapshot)
        throw new ApiError(
          409,
          "quota_target_changed",
          "Selected quota account changed while reading",
        );
      return snapshot;
    },
  };
}

type AccountOwner = {
  id: string;
  revision: number;
  hostId: string;
  providerId: string;
  displayName: string | null;
  removedAt: number | null;
  revokedAt: number | null;
  identity: {
    account: { id: string; userId: string };
    profile: { kind: "registered"; profileId: string } | { kind: "current" };
  };
};

export function quotaProfileLinks(
  snapshots: readonly QuotaSnapshot[],
  registry: (hostId: string) => {
    entries: readonly AccountOwner[];
    signedOut: ReadonlySet<string>;
  },
): NonNullable<QuotaInventory["profileLinks"]> {
  const links: NonNullable<QuotaInventory["profileLinks"]> = [];
  for (const snapshot of snapshots) {
    const { machineId, providerId, pluginId, accountKey, resourceId } =
      snapshot.target;
    if (
      providerId !== "codex" ||
      pluginId !== "provider-codex" ||
      !accountKey ||
      resourceId !== JSON.stringify([machineId, providerId]) ||
      machineId.startsWith("source:")
    )
      continue;
    const { entries, signedOut } = registry(machineId);
    if (entries.length >= 200) continue;
    const matches = entries.filter(
      (entry) =>
        entry.hostId === machineId &&
        entry.providerId === providerId &&
        accountKey === "openai:chatgpt:" + entry.identity.account.id,
    );
    if (
      new Set(matches.map((entry) => entry.identity.account.userId)).size !== 1
    )
      continue;
    for (const entry of matches) {
      const profile = entry.identity.profile;
      if (
        entry.revokedAt !== null ||
        entry.removedAt !== null ||
        (profile.kind === "registered" && signedOut.has(profile.profileId))
      )
        continue;
      links.push({
        snapshotId: snapshot.snapshotId,
        accountRef: entry.id,
        revision: entry.revision,
        label: entry.displayName,
      });
    }
  }
  return links;
}
