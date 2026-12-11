import type { PluginAgentConfigurationContext } from "@get-bb/plugin-sdk";
import { threadPluginMetadata } from "@bb/db";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { setPluginAgentContributions } from "../../src/services/plugins/plugin-agent-contributions.js";
import { startSpecialist, cleanupConnectedFixture } from "../helpers/agent-team-fanout-connected.js";
import { withTestHarness } from "../helpers/test-app.js";

afterEach(() => { setPluginAgentContributions(undefined); cleanupConnectedFixture(); });

it("preserves frozen server policy across plugin configuration and instructions and binds real CLI calls to the managed project", async () => {
  await withTestHarness(async (harness) => {
    const dir = join(harness.config.dataDir, "policy-probe-plugin");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "bb-plugin-policy-probe", version: "0.1.0",
      bb: { name: "Policy probe", description: "Test", branding: { icon: "Zap" }, server: "./server.ts" } }));
    await writeFile(join(dir, "server.ts"), "export default function plugin() {}\n");
    const installed = await harness.pluginService.installPath(dir);
    const api = harness.pluginService.getApi(installed.id);
    if (!api) throw new Error("Missing test plugin");
    const configured: string[] = [], instructed: string[] = [];
    let cliCalls = 0;
    let sawForgedMetadata = false;
    const contexts: PluginAgentConfigurationContext[] = [];
    api.agents.configure((context) => {
      contexts.push(context);
      if ("experimental_teamContext" in context.pluginMetadata) sawForgedMetadata = true;
      if (context.experimental_teamContext) {
        expect(Object.isFrozen(context.experimental_teamContext)).toBe(true);
        expect(Reflect.set(context.experimental_teamContext, "memoryProjectId", "foreign-project")).toBe(false);
        configured.push(context.experimental_teamContext.memoryProjectId);
      }
      return { tools: [], skills: [] };
    });
    api.agents.contributeInstructions((context) => {
      if (!context.experimental_teamContext) return null;
      expect(Object.isFrozen(context.experimental_teamContext)).toBe(true);
      instructed.push(context.experimental_teamContext.memoryProjectId);
      return "CLI_POLICY_PROBE " + context.experimental_teamContext.memoryProjectId;
    });
    api.cli.register({ name: "policy-probe", summary: "Probe", run(_argv, ctx) {
      cliCalls++;
      return { exitCode: 0, stdout: JSON.stringify({ projectId: ctx.projectId,
        team: ctx.experimental_teamContext, frozen: Object.isFrozen(ctx.experimental_teamContext) }) };
    } });
    setPluginAgentContributions(harness.pluginService);
    const { data, rpc, child } = await startSpecialist(harness, 2, 2, 2);
    try {
      expect(configured.length).toBeGreaterThanOrEqual(3);
      expect(instructed.length).toBeGreaterThanOrEqual(3);
      expect(configured.every((project) => project === data.thread.projectId)).toBe(true);
      expect(instructed.every((project) => project === data.thread.projectId)).toBe(true);
      expect(JSON.stringify(rpc.requests)).toContain("CLI_POLICY_PROBE");
      harness.db.insert(threadPluginMetadata).values({ threadId: child.threadId, pluginId: installed.id,
        metadataJson: JSON.stringify({ experimental_teamContext: { memoryProjectId: "foreign-project" } }) }).run();
      const captured = contexts.find((context) => context.thread.id === child.threadId);
      if (!captured) throw new Error("Missing actual managed plugin context");
      await harness.pluginService.resolveAgentConfiguration({ context: captured, skillIdsByPlugin: new Map() });
      expect(sawForgedMetadata).toBe(true);
      expect(configured.every((project) => project === data.thread.projectId)).toBe(true);
      const call = (projectId?: string) => harness.app.request("/api/v1/plugins/" + installed.id + "/cli", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ argv: ["--json"], threadId: child.threadId, projectId,
          experimental_teamContext: { memoryProjectId: "foreign-project" } }),
      });
      const response = await call();
      expect(response.status).toBe(200);
      const result = await response.json();
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ projectId: data.thread.projectId, frozen: true,
        team: { memoryProjectId: data.thread.projectId, requestId: data.accepted.request.id } });
      const callsBefore = cliCalls;
      const forbidden = await (await call("foreign-project")).json();
      expect(forbidden.exitCode).not.toBe(0);
      expect(cliCalls).toBe(callsBefore);
    } finally { rpc.unregister(); }
  });
}, 60_000);
