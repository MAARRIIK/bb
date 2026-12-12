import { UsageLocale } from "./usage-locale.js";
// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@get-bb/plugin-sdk/testing/app";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import * as settingsModule from "./settings.js";
import { providerUsageRpcContract } from "./server.js";
import type { UsageRequest } from "./server.js";
import { loadUsage, UsageSettingsContent } from "./settings.js";
import type {
  UsageMachine,
  UsageProvider,
  UsageSnapshot,
} from "./usage-schema.js";

installTestPluginRuntime();

function account(id: string, providerId = "codex"): UsageProvider {
  return {
    source: { pluginId: "test-source", displayName: "Test source" },
    observedAt: null,
    id,
    providerId,
    accountLabel: `${id}@example.com`,
    displayName: providerId === "codex" ? "Codex" : "Claude Code",
    logoUrl: null,
    icon: null,
    strings: { iconTint: null },
    signInHint: "Sign in again.",
    expiredHint: "Session expired.",
    usage: {
      status: "ok",
      accountEmail: `${id}@example.com`,
      planLabel: "Ultra",
      windows: [
        {
          id: "window-1",
          model: null,
          label: "Weekly limit",
          usedPercent: 42,
          resetsAt: new Date(Date.now() + 3600_000).toISOString(),
          cost: null,
        },
      ],
    },
  };
}
const machine = (id: string, providers: UsageProvider[]): UsageMachine => ({
  id,
  displayName: id === "source:pool" ? "Account Pooler" : "My machine",
  status: "connected",
  error: null,
  providers,
});

function usageState() {
  const state: { machines: UsageMachine[]; error: boolean } = {
    machines: [],
    error: false,
  };
  return {
    state,
    target: {
      disposed: () => false,
      setMachines: (machines: UsageMachine[]) => {
        state.machines = machines;
      },
      setError: (error: boolean) => {
        state.error = error;
      },
    },
  };
}

function recordingUsage(respond: (input: UsageRequest) => UsageSnapshot) {
  const calls: UsageRequest[] = [];
  const getUsage = async (input: UsageRequest) => {
    calls.push(input);
    return respond(input);
  };
  return { calls, getUsage };
}

function renderContent(
  props: Partial<Parameters<typeof UsageSettingsContent>[0]>,
) {
  return renderToStaticMarkup(
    <UsageSettingsContent
      machines={[]}
      selectedId={null}
      loading={false}
      error={false}
      onSelect={() => {}}
      onRefresh={() => {}}
      {...props}
    />,
  );
}

describe("loadUsage", () => {
  it("fetches all providers only in the selected source and forwards force", async () => {
    const machines = [
      machine("host", [account("local")]),
      machine("source:pool", [
        account("first"),
        account("second"),
        account("third", "claude-code"),
      ]),
    ];
    const { calls, getUsage } = recordingUsage(() => ({ machines }));
    const { state, target } = usageState();
    await loadUsage(getUsage, null, false, target);
    expect(calls).toEqual([
      { force: false, machineIds: null, providerIds: [], maxAgeMs: 60_000 },
      {
        force: false,
        machineIds: ["source:pool"],
        providerIds: ["codex", "claude-code"],
        maxAgeMs: 60_000,
      },
    ]);
    expect(state.machines).toBe(machines);
    await loadUsage(getUsage, null, true, target);
    expect(calls[3]).toMatchObject({
      force: true,
      machineIds: ["source:pool"],
    });
  });

  it("uses machine usage when the pool is disabled", async () => {
    const { calls, getUsage } = recordingUsage(() => ({
      machines: [machine("host", [account("local")])],
    }));
    await loadUsage(getUsage, null, false, usageState().target);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({
      machineIds: ["host"],
      providerIds: ["codex"],
    });
  });

  it("keeps an enabled empty pool selected without fetching machine quotas", async () => {
    const machines = [
      machine("host", [account("local")]),
      machine("source:pool", []),
    ];
    const { calls, getUsage } = recordingUsage(() => ({ machines }));
    const { state, target } = usageState();
    await loadUsage(getUsage, null, false, target);
    expect(calls).toHaveLength(1);
    expect(state.machines).toBe(machines);
  });

  it("retains measured accounts when reloading fails", async () => {
    const measured = [machine("source:pool", [account("first")])];
    let failed = false;
    const getUsage = async () => {
      if (failed) throw new Error("private transport detail");
      return { machines: measured };
    };
    const { state, target } = usageState();
    await loadUsage(getUsage, null, false, target);
    failed = true;
    await loadUsage(getUsage, null, true, target);
    expect(state).toEqual({ machines: measured, error: true });
    const html = renderContent({ machines: state.machines, error: true });
    expect(html).toContain("Showing last update");
    expect(html).toContain("first@example.com");
    expect(html).toContain("42% used");
  });

  it("reports a transport failure without keeping the raw error", async () => {
    const { state, target } = usageState();
    await loadUsage(
      async () => {
        throw new Error("Unexpected token 'b', bb connect...");
      },
      null,
      false,
      target,
    );
    expect(state).toEqual({ machines: [], error: true });
    const html = renderContent({ error: true });
    expect(html).toContain("Couldn’t load usage.");
    expect(html).not.toContain("Retry usage refresh");
  });
});

describe("UsageSettingsContent", () => {
  it("groups the selected source's accounts with icons, labels and reset times", () => {
    const html = renderContent({
      machines: [
        machine("host", [account("local")]),
        machine("source:pool", [
          account("first"),
          account("second"),
          account("third", "claude-code"),
        ]),
      ],
    });
    expect(html.match(/<h3[^>]*>Codex<\/h3>/g)).toHaveLength(2);
    expect(html).toContain("first@example.com");
    expect(html).toContain("second@example.com");
    expect(html).not.toContain("local@example.com");
    expect(html.match(/Resets in/g)).toHaveLength(3);
  });

  it("renders loading before any source is known", () => {
    expect(renderContent({ loading: true })).toContain("Loading usage…");
  });

  it("shows pending measurements without inventing usage, then reports an unavailable account gracefully", () => {
    const resource = { ...account("pending"), usage: null };
    const pending = renderContent({
      machines: [machine("source:pool", [resource])],
      loading: true,
    });
    expect(pending).toContain("Loading usage…");
    expect(pending).not.toContain("0% used");
    const failed = renderContent({
      machines: [
        {
          ...machine("source:pool", [resource]),
          error: "Some usage could not be refreshed.",
        },
      ],
    });
    expect(failed).toContain("Couldn’t load usage.");
    expect(failed).toContain("Usage unavailable.");
    expect(failed).not.toContain("Showing the last");
  });

  it("keeps authentication and plans without limits distinct from loading and errors", () => {
    const first = account("signed-out");
    first.usage = { status: "unauthenticated" };
    const second = account("expired");
    second.usage = { status: "expired" };
    const third = account("unlimited");
    third.usage = {
      status: "ok",
      accountEmail: "unlimited@example.com",
      planLabel: null,
      windows: [],
    };
    const html = renderContent({
      machines: [machine("source:pool", [first, second, third])],
    });
    expect(html).toContain("Sign in again.");
    expect(html).toContain("Session expired.");
    expect(html).toContain("No usage limits reported for this plan.");
    expect(html).not.toContain("0% used");
  });
});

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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("refreshes only the clicked settings quota account and retains sibling state", async () => {
  let machines = quotaMachines();
  const sibling = machines[0]?.providers[1];
  const foreign = machines[1];
  const calls: UsageRequest[] = [];
  let pending = Promise.resolve();
  const slot = render(
    <UsageSettingsContent
      machines={machines}
      selectedId="source:pool"
      loading={false}
      error={false}
      onSelect={() => {}}
      onRefresh={() => {}}
      onQuotaRefresh={(target) => {
        pending = settingsModule.refreshQuotaAccount(
          async (input) => {
            calls.push(input);
            return {
              machines: [
                {
                  id: "source:pool",
                  displayName: "Old response label",
                  status: "connected",
                  error: null,
                  providers: [quotaAccount("A", 13)],
                },
              ],
            };
          },
          target,
          {
            disposed: () => false,
            currentMachines: () => machines,
            setMachines: (next) => {
              machines = next;
            },
          },
        );
      }}
    />,
  );
  fireEvent.click(
    slot.getByRole("button", { name: "Refresh quota for Quota A" }),
  );
  await pending;
  expect(calls).toEqual([
    {
      force: true,
      machineIds: ["source:pool"],
      maxAgeMs: 0,
      providerIds: ["codex"],
      resourceRefs: [{ pluginId: "pool/plugin", resourceId: "raw:A" }],
      expectedTargets: [
        {
          machineId: "source:pool",
          pluginId: "pool/plugin",
          resourceId: "raw:A",
          providerId: "codex",
          accountKey: "issuer:A",
        },
      ],
    },
  ]);
  expect(
    machines[0]?.providers[0]?.quotaObservation?.windows[0]?.usedPercent,
  ).toBe(13);
  expect(machines[0]?.providers[1]).toBe(sibling);
  expect(machines[1]).toBe(foreign);
  expect(
    slot
      .getByRole("button", { name: "Choose an account to refresh quota" })
      .hasAttribute("disabled"),
  ).toBe(true);
});

it.each(["unsupported", "unknown", "offline"])(
  "does not dispatch settings quota refresh for %s",
  (state) => {
    const machines = quotaMachines();
    const source = machines[0];
    if (source === undefined) throw new Error("Missing source");
    const selected = quotaAccount("A", 42, state !== "unsupported");
    if (state === "unknown") delete selected.refreshSupported;
    source.providers = [selected];
    if (state === "offline") source.status = "disconnected";
    const refresh = vi.fn();
    const slot = render(
      <UsageSettingsContent
        machines={machines}
        selectedId="source:pool"
        loading={false}
        error={false}
        onSelect={() => {}}
        onRefresh={() => {}}
        onQuotaRefresh={refresh}
      />,
    );
    const button = slot.getByRole("button", {
      name: "Refresh quota for Quota A",
    });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.parentElement?.getAttribute("title")).toBe(
      button.getAttribute("aria-description"),
    );
    expect(button.getAttribute("aria-description")).toBe(
      state === "offline"
        ? "This account is unavailable."
        : state === "unsupported"
          ? "This source does not support refreshing quota."
          : "Quota refresh availability is unknown.",
    );
    fireEvent.click(button);
    expect(refresh).not.toHaveBeenCalled();
  },
);

it.each(["success", "failure"])(
  "discards late settings selected-account %s after identity change or removal",
  async (outcome) => {
    const { quotaRefreshTarget } = await import("./usage-refresh.js");
    for (const change of ["issuer", "scope", "removed"]) {
      let machines = quotaMachines();
      const account = machines[0]?.providers[0];
      if (account === undefined) throw new Error("Missing selected account");
      const target = quotaRefreshTarget("source:pool", account);
      if (target === undefined) throw new Error("Missing target");
      let resolve!: (value: UsageSnapshot) => void;
      let reject!: (reason: unknown) => void;
      const delayed = new Promise<UsageSnapshot>((yes, no) => {
        resolve = yes;
        reject = no;
      });
      const pending = settingsModule.refreshQuotaAccount(
        () => delayed,
        target,
        {
          disposed: () => false,
          currentMachines: () => machines,
          setMachines: (next) => {
            machines = next;
          },
        },
      );
      const replacement = quotaMachines();
      const newer = replacement[0]?.providers[0];
      if (newer?.quotaObservation === undefined)
        throw new Error("Missing newer observation");
      newer.accountLabel = "Current B";
      if (change === "issuer")
        newer.quotaObservation.resource.accountKey = "issuer:new-B";
      if (change === "scope")
        newer.quotaObservation.resource.scope = {
          kind: "host",
          hostId: "other-host",
          hostName: "Other",
        };
      if (change === "removed") replacement.splice(0, 1);
      machines = replacement;
      if (outcome === "success") resolve({ machines: quotaMachines() });
      else reject(new Error("private transport failure"));
      await pending;
      expect(machines).toBe(replacement);
      expect(JSON.stringify(machines)).not.toContain(
        "private transport failure",
      );
      expect(newer.refreshError).toBeUndefined();
    }
  },
);

it("retains settings quota and siblings with a sanitized selected action failure", async () => {
  const { quotaRefreshTarget } = await import("./usage-refresh.js");
  let machines = quotaMachines();
  const selected = machines[0]?.providers[0];
  if (selected === undefined) throw new Error("Missing selected");
  const target = quotaRefreshTarget("source:pool", selected);
  if (target === undefined) throw new Error("Missing target");
  const sibling = machines[0]?.providers[1];
  const other = machines[1];
  await settingsModule.refreshQuotaAccount(
    async () => {
      throw new Error("private transport detail");
    },
    target,
    {
      disposed: () => false,
      currentMachines: () => machines,
      setMachines: (next) => {
        machines = next;
      },
    },
  );
  expect(machines[0]?.providers[0]).toMatchObject({
    quotaObservation: selected.quotaObservation,
    refreshError: "Quota could not be refreshed.",
  });
  expect(machines[0]?.providers[1]).toBe(sibling);
  expect(machines[1]).toBe(other);
  expect(JSON.stringify(machines)).not.toContain("private transport detail");
});

it.each(["success", "failure"])(
  "keeps newer manual quota after an older settings background %s",
  async (outcome) => {
    const ticks: Array<() => void> = [];
    const originalSetInterval = globalThis.setInterval;
    const intervalHandle = originalSetInterval(() => {}, 2_147_483_647);
    globalThis.clearInterval(intervalHandle);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    vi.spyOn(window, "setInterval").mockImplementation((handler) => {
      if (typeof handler !== "function")
        throw new Error("Expected interval callback");
      ticks.push(() => handler());
      return intervalHandle;
    });
    let release!: (value: UsageSnapshot) => void;
    let reject!: (reason: unknown) => void;
    const held = new Promise<UsageSnapshot>((yes, no) => {
      release = yes;
      reject = no;
    });
    let inventories = 0;
    const calls: UsageRequest[] = [];
    const slot = renderSlot<
      Record<string, never>,
      typeof providerUsageRpcContract
    >(
      { component: settingsModule.UsageSettings },
      {},
      {
        experimental_rpcContract: providerUsageRpcContract,
        rpc: {
          getUsage: async (input) => {
            calls.push(input);
            if (input.force)
              return {
                machines: [
                  {
                    id: "source:pool",
                    displayName: "Pool",
                    status: "connected",
                    error: null,
                    providers: [quotaAccount("A", 13)],
                  },
                ],
              };
            if (input.providerIds.length === 0 && ++inventories === 2)
              return held;
            return { machines: quotaMachines() };
          },
        },
      },
    );
    try {
      const button = await slot.findByRole("button", {
        name: "Refresh quota for Quota A",
      });
      await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
      if (ticks.length === 0) throw new Error("Missing background interval");
      await act(async () => {
        for (const tick of [...ticks]) tick();
        fireEvent.click(button);
      });
      expect(inventories).toBe(2);
      await slot.findByText("13% used", { exact: false });
      expect(calls.filter((call) => call.force)).toHaveLength(1);
      const count = calls.length;
      await act(async () => {
        if (outcome === "success") release({ machines: quotaMachines() });
        else reject(new Error("private old background failure"));
        await held.catch(() => undefined);
      });
      expect(slot.getByText("13% used", { exact: false })).toBeTruthy();
      expect(slot.queryByText("42% used", { exact: false })).toBeNull();
      expect(
        slot.queryByText("Couldn’t refresh. Showing last update.", {
          exact: false,
        }),
      ).toBeNull();
      expect(
        slot.queryByText("private old background failure", { exact: false }),
      ).toBeNull();
      expect(
        slot
          .getByRole("button", { name: "Refresh quota for Quota A" })
          .hasAttribute("disabled"),
      ).toBe(false);
      expect(calls).toHaveLength(count);
    } finally {
      release({ machines: quotaMachines() });
      await held.catch(() => undefined);
      slot.unmount();
    }
  },
);

it("Russian settings keep localized refresh, independent windows and unavailable reasons", () => {
  const source: UsageMachine = {
    id: "source:test",
    displayName: "Test source",
    status: "connected",
    providers: [account("a")],
    error: null,
  };
  const view = render(
    <UsageLocale language="ru">
      <UsageSettingsContent
        machines={[source]}
        selectedId={source.id}
        loading={false}
        error={false}
        onSelect={() => {}}
        onRefresh={() => {}}
      />
    </UsageLocale>,
  );
  expect(view.getByText("Лимиты использования")).toBeTruthy();
  expect(view.getByRole("button", { name: "Обновить данные" })).toBeTruthy();
  expect(view.getByText(/Общий лимит всех моделей аккаунта/)).toBeTruthy();
});
