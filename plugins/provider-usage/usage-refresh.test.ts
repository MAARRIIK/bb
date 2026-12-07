import { expect, it } from "vitest";
import type { UsageMachine, UsageProvider } from "./usage-schema.js";
import {
  currentQuotaTarget,
  mergeQuotaRefresh,
  quotaRefreshTarget,
} from "./usage-refresh.js";

function quotaAccount(
  id: string,
  usedPercent = 42,
  refreshSupported: boolean | undefined = true,
): UsageProvider {
  return {
    id: `display-only-${id}`,
    providerId: "codex",
    displayName: "Codex",
    accountLabel: `Quota ${id}`,
    source: { pluginId: "pool/plugin", displayName: "Pool" },
    observedAt: 2000,
    logoUrl: null,
    icon: null,
    strings: { iconTint: null },
    signInHint: "Sign in.",
    expiredHint: "Expired.",
    usage: null,
    refreshSupported,
    quotaObservation: {
      resource: {
        id: `raw:${id}`,
        providerId: "codex",
        accountKey: `issuer:${id}`,
        label: `Quota ${id}`,
        scope: { kind: "shared" },
      },
      observedAt: 2000,
      availability: "observed",
      refreshError: null,
      windows: [
        {
          id: "primary",
          model: null,
          kind: "five-hour",
          durationSeconds: 18000,
          legacyDisplayMinutes: 300,
          state: "known",
          usedPercent,
          utilizationPrecision: "exact-provider",
          resetsAt: null,
          observedAt: 2000,
          measurementSource: "header",
          utilizationObservedAt: 1000,
          utilizationSource: "header",
          reportedStatus: null,
        },
      ],
    },
  };
}
function quotaMachines(): UsageMachine[] {
  return [
    {
      id: "source:pool",
      displayName: "Pool",
      status: "connected",
      error: null,
      providers: [quotaAccount("A"), quotaAccount("B", 73)],
    },
    {
      id: "other-host",
      displayName: "Other",
      status: "connected",
      error: null,
      providers: [quotaAccount("C", 91)],
    },
  ];
}

it("merges one full observation without replacing sibling rows or current labels", () => {
  const machines = quotaMachines();
  const source = machines[0];
  const account = source?.providers[0];
  if (source === undefined || account === undefined)
    throw new Error("Missing selected account");
  const target = quotaRefreshTarget(source.id, account);
  if (target === undefined) throw new Error("Missing target");
  account.accountLabel = "Current visible label";
  account.source.displayName = "Current source label";
  const incoming = quotaAccount("A", 13);
  incoming.refreshError = "Source retained data";
  const merged = mergeQuotaRefresh(machines, target, [
    { ...source, providers: [incoming] },
  ]);
  expect(merged[0]?.providers[0]).toMatchObject({
    accountLabel: "Current visible label",
    source: { displayName: "Current source label" },
    refreshError: "Source retained data",
    quotaObservation: incoming.quotaObservation,
  });
  expect(merged[0]?.providers[1]).toBe(source.providers[1]);
  expect(merged[1]).toBe(machines[1]);
});

it.each(["source", "resource", "issuer", "provider", "scope"])(
  "discards an incompatible incoming %s without losing retained quota",
  (change) => {
    const machines = quotaMachines();
    const selected = machines[0]?.providers[0];
    if (selected === undefined) throw new Error("Missing selected");
    const target = quotaRefreshTarget("source:pool", selected);
    if (target === undefined) throw new Error("Missing target");
    const incoming = quotaAccount("A", 13);
    const observed = incoming.quotaObservation;
    if (observed === undefined) throw new Error("Missing observation");
    if (change === "source") incoming.source.pluginId = "foreign-source";
    if (change === "resource") observed.resource.id = "foreign-resource";
    if (change === "issuer") observed.resource.accountKey = "foreign-issuer";
    if (change === "provider") observed.resource.providerId = "claude-code";
    if (change === "scope")
      observed.resource.scope = {
        kind: "host",
        hostId: "other-host",
        hostName: "Other",
      };
    const merged = mergeQuotaRefresh(machines, target, [
      {
        id: "source:pool",
        displayName: "Pool",
        status: "connected",
        error: null,
        providers: [incoming],
      },
    ]);
    expect(merged[0]?.providers[0]?.quotaObservation).toBe(
      selected.quotaObservation,
    );
    expect(merged[0]?.providers[0]?.refreshError).toBe(
      "Quota response did not match the selected account.",
    );
    expect(merged[0]?.providers[1]).toBe(machines[0]?.providers[1]);
  },
);

it("keeps last quota on sanitized transport failure and never resurrects a removed target", () => {
  const machines = quotaMachines();
  const selected = machines[0]?.providers[0];
  if (selected === undefined) throw new Error("Missing selected");
  const target = quotaRefreshTarget("source:pool", selected);
  if (target === undefined) throw new Error("Missing target");
  const failed = mergeQuotaRefresh(machines, target, null);
  expect(failed[0]?.providers[0]).toMatchObject({
    quotaObservation: selected.quotaObservation,
    refreshError: "Quota could not be refreshed.",
  });
  expect(failed[0]?.providers[1]).toBe(machines[0]?.providers[1]);
  const removed = machines.slice(1);
  expect(currentQuotaTarget(removed, target)).toBe(false);
  expect(mergeQuotaRefresh(removed, target, machines)).toBe(removed);
  expect(mergeQuotaRefresh(removed, target, null)).toBe(removed);
});

it.each([false, undefined])(
  "publishes a matched response refresh capability truthfully: %s",
  (capability) => {
    const machines = quotaMachines();
    const selected = machines[0]?.providers[0];
    const source = machines[0];
    if (selected === undefined || source === undefined)
      throw new Error("Missing selected");
    const target = quotaRefreshTarget(source.id, selected);
    if (target === undefined) throw new Error("Missing target");
    const incoming = quotaAccount("A", 13, capability);
    if (capability === undefined) delete incoming.refreshSupported;
    const result = mergeQuotaRefresh(machines, target, [
      { ...source, providers: [incoming] },
    ]);
    expect(result[0]?.providers[0]?.quotaObservation).toEqual(
      incoming.quotaObservation,
    );
    expect(result[0]?.providers[0]?.refreshSupported).toBe(capability);
    expect(currentQuotaTarget(result, target)).toBe(false);
    expect(result[0]?.providers[1]).toBe(source.providers[1]);
    expect(result[1]).toBe(machines[1]);
  },
);
