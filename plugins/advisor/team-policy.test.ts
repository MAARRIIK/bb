import { expect, it } from "vitest";
import { createFakePluginHost, makePluginAgentConfigurationContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "./server.js";

it("does not review a visible managed thread without its own switch, even when a stale tool and global switch are present", async () => {
  let transcriptReads = 0;
  const host = createFakePluginHost({ pluginId: "advisor", settings: { enabled: true }, sdk: {
    experimental_agentTeams: { destination: async () => ({ kind: "provider", reason: "managed", activeTeamLaunch: null }) },
    threads: { get: async () => ({ id: "visible-managed", visibility: "visible" }),
      timeline: async () => { transcriptReads++; throw new Error("not approved to read"); } },
  } });
  try {
    await plugin(host.bb);
    const result = await host.harness.callAgentTool("advisor_review", { focus: "stale tool" },
      { threadId: "visible-managed", projectId: "project-test", signal: new AbortController().signal });
    expect(JSON.stringify(result)).toMatch(/not (an )?approval/);
    expect(transcriptReads).toBe(0);
  } finally { await host.harness.dispose(); }
});

const team = { requestId: "request", taskId: "task", roleId: "chief", executionId: "execution",


  requestGeneration: 0, taskGeneration: 0, advisorActivation: "explicit-thread" as const,
  memoryScope: "project" as const, memoryProjectId: "project-test" };

it("starts off and does not inherit a global switch into a managed team thread", async () => {
  const host = createFakePluginHost({ pluginId: "advisor" });
  try {
    await plugin(host.bb);
    const ordinary = makePluginAgentConfigurationContext();
    expect((await host.harness.resolveAgentConfiguration(ordinary)).tools).toEqual([]);
    await host.harness.setSettings({ enabled: true });
    expect((await host.harness.resolveAgentConfiguration(ordinary)).tools).toHaveLength(1);
    const managed = makePluginAgentConfigurationContext({ experimental_teamContext: team });
    expect((await host.harness.resolveAgentConfiguration(managed)).tools).toEqual([]);
    await host.harness.callRpc("setThreadToggle", { threadId: managed.thread.id, enabled: true });
    expect((await host.harness.resolveAgentConfiguration(managed)).tools).toHaveLength(1);
    await host.harness.callRpc("setThreadToggle", { threadId: managed.thread.id, enabled: null });
    expect((await host.harness.resolveAgentConfiguration(managed)).tools).toEqual([]);
  } finally { await host.harness.dispose(); }
});

it("refuses a stale Advisor tool held by a hidden managed thread even with the global switch on", async () => {
  const timeline = { called: false };
  const host = createFakePluginHost({ pluginId: "advisor", settings: { enabled: true }, sdk: { experimental_agentTeams: { destination: async () => ({ kind: "provider", reason: "managed", activeTeamLaunch: null }) }, threads: {
    get: async () => ({ id: "managed", visibility: "hidden" }),
    timeline: async () => { timeline.called = true; throw new Error("must not read transcript"); },
  } } });
  try {
    await plugin(host.bb);
    const result = await host.harness.callAgentTool("advisor_review", { focus: "review" },
      { threadId: "managed", projectId: "project-test", signal: new AbortController().signal });
    expect(JSON.stringify(result)).toMatch(/not (an )?approval/);
    expect(JSON.stringify(result)).toMatch(/off|explicit per-thread/);
    expect(timeline.called).toBe(false);
  } finally { await host.harness.dispose(); }
});

it("does not auto-review a visible managed idle thread under a global switch", async () => {
  let transcriptReads = 0;
  const host = createFakePluginHost({ pluginId: "advisor", settings: { enabled: true }, sdk: {
    experimental_agentTeams: { destination: async () => ({ kind: "provider", reason: "managed", activeTeamLaunch: null }) },
    threads: { get: async () => ({ id: "automatic-managed", visibility: "visible", status: "idle" }),
      timeline: async () => { transcriptReads++; throw new Error("not approved"); } },
  } });
  try {
    await plugin(host.bb);
    const outcome = await host.harness.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "automatic-managed", visibility: "visible" }),
      lastAssistantText: "Completed substantial implementation and verification",
    });
    expect(outcome.errors).toEqual([]);
    expect(transcriptReads).toBe(0);
    expect(await host.harness.callRpc("threadToggle", { threadId: "automatic-managed" }))
      .toMatchObject({ enabled: false, override: null, globalEnabled: true });
  } finally { await host.harness.dispose(); }
});

it("retains the server-derived managed policy through reload even when a legacy context has no team field", async () => {
  let host = createFakePluginHost({ pluginId: "advisor", settings: { enabled: true } });
  try {
    await plugin(host.bb);
    const context = makePluginAgentConfigurationContext({ experimental_teamContext: team });
    expect((await host.harness.resolveAgentConfiguration(context)).tools).toEqual([]);
    host = await host.harness.reload(plugin);
    expect((await host.harness.resolveAgentConfiguration(makePluginAgentConfigurationContext())).tools).toEqual([]);
    await host.harness.callRpc("setThreadToggle", { threadId: context.thread.id, enabled: true });
    expect((await host.harness.resolveAgentConfiguration(context)).tools).toHaveLength(1);
    const result = await host.harness.callAgentTool("advisor_review", { focus: "ownership unavailable" },
      { threadId: context.thread.id, projectId: "project-test", signal: new AbortController().signal });
    expect(JSON.stringify(result)).toContain("could not verify");
    expect(JSON.stringify(result)).toContain("not approval");
  } finally { await host.harness.dispose(); }
});
