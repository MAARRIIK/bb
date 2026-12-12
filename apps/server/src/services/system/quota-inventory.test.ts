import { expect, it } from "vitest";
import { quotaInventorySnapshots, quotaProfileLinks } from "./quota.js";

it("keeps a failed cached measurement scoped to its account without exposing source errors", () => {
  const account = (key: string, refreshError: string | null) => ({
    providerId: "codex",
    displayName: "Codex",
    accountLabel: key,
    source: { pluginId: "pool", displayName: "Pool" },
    resourceIdentity: { resourceId: key, accountKey: key, scope: "shared" },
    observedAt: 2000,
    quotaObservation: {
      availability: "observed",
      refreshError,
      windows: [
        {
          id: "weekly",
          kind: "weekly",
          model: null,
          usedPercent: 40,
          utilizationPrecision: "exact-provider",
          utilizationObservedAt: 1000,
          utilizationSource: "usage",
          observedAt: 2000,
          resetsAt: null,
        },
      ],
    },
    usage: null,
  });
  const snapshots = quotaInventorySnapshots.parse({
    machines: [
      {
        id: "source:pool",
        status: "connected",
        providers: [account("A", "private-source-error"), account("B", null)],
      },
    ],
  });
  expect(snapshots).toMatchObject([
    {
      target: { accountKey: "A" },
      refreshError: "Usage refresh unavailable; last observation retained.",
      windows: [{ usedPercent: 40, utilizationObservedAt: 1000 }],
    },
    { target: { accountKey: "B" }, refreshError: null },
  ]);
  expect(JSON.stringify(snapshots)).not.toContain("private-source-error");
});

it("links native Codex quota only to a matching active owner on this machine", () => {
  const [snapshot] = quotaInventorySnapshots.parse({
    machines: [
      {
        id: "host-a",
        status: "connected",
        providers: [
          {
            providerId: "codex",
            displayName: "Codex",
            accountLabel: null,
            source: { pluginId: "provider-codex", displayName: "Codex" },
            resourceIdentity: {
              resourceId: JSON.stringify(["host-a", "codex"]),
              accountKey: "openai:chatgpt:A",
              scope: "host",
            },
            observedAt: 1000,
            usage: { status: "ok", windows: [] },
          },
        ],
      },
    ],
  });
  if (!snapshot) throw new Error("Missing quota");
  const entry = {
    id: "a",
    revision: 2,
    displayName: "Work",
    hostId: "host-a",
    providerId: "codex",
    removedAt: null,
    revokedAt: null,
    identity: {
      profile: { kind: "registered" as const, profileId: "work" },
      account: { id: "A", userId: "user" },
    },
  };
  const registry = () => ({
    entries: [
      entry,
      {
        ...entry,
        id: "b",
        identity: { ...entry.identity, account: { id: "B", userId: "other" } },
      },
    ],
    signedOut: new Set<string>(),
  });
  expect(quotaProfileLinks([snapshot], registry)).toEqual([
    {
      snapshotId: snapshot.snapshotId,
      accountRef: "a",
      revision: 2,
      label: "Work",
    },
  ]);
  for (const override of [
    { revokedAt: 1 },
    { removedAt: 1 },
    { hostId: "other" },
    { providerId: "other" },
  ]) {
    expect(
      quotaProfileLinks([snapshot], () => ({
        ...registry(),
        entries: [{ ...entry, ...override }],
      })),
    ).toEqual([]);
  }
  expect(
    quotaProfileLinks([snapshot], () => ({
      ...registry(),
      signedOut: new Set(["work"]),
    })),
  ).toEqual([]);
  expect(
    quotaProfileLinks([snapshot], () => ({
      ...registry(),
      entries: [
        entry,
        {
          ...entry,
          id: "c",
          identity: {
            ...entry.identity,
            account: { id: "A", userId: "other" },
          },
        },
      ],
    })),
  ).toEqual([]);
  for (const override of [
    { accountKey: null },
    { pluginId: "pool" },
    { resourceId: "other" },
  ]) {
    expect(
      quotaProfileLinks(
        [{ ...snapshot, target: { ...snapshot.target, ...override } }],
        registry,
      ),
    ).toEqual([]);
  }
});
