import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { ThreadEvent } from "@bb/domain";
import {
  createScriptedEchoRuntime,
  createScriptedEchoLaunch,
  createScriptedEchoRequestRecord,
  fullRuntimeOptions,
} from "./test/runtime-test-harness.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

it.each(["unbound", "bound"])(
  "enforces private credential provenance before thread dispatch and diagnostics (%s)",
  async (binding) => {
    const root = mkdtempSync(join(tmpdir(), "bb-private-env-"));
    roots.push(root);
    const record = createScriptedEchoRequestRecord();
    const events: ThreadEvent[] = [];
    const key = "sk-or-v1-" + "1".repeat(64);
    const launch = {
      ...createScriptedEchoLaunch({ pluginId: "provider-openrouter" }),
      privateEnvNames: ["OPENROUTER_API_KEY"],
    };
    const runtime = createScriptedEchoRuntime({
      runtime: {
        workspacePath: root,
        env: record.env,
        shellEnv: { OPENROUTER_API_KEY: "ambient-key" },
        onEvent: (event) => events.push(event),
      },
    });
    const contributedEnv = [
      {
        name: "OPENROUTER_API_KEY",
        value: "global-key",
        source: { core: "machine-environment" as const },
        reason: "Global",
      },
      {
        name: "OPENROUTER_API_KEY",
        value: "project-key",
        source: { core: "project-environment" as const },
        reason: "Project",
      },
      {
        name: "OPENROUTER_API_KEY",
        value: "other-plugin-key",
        source: { plugin: "other-plugin" },
        reason: "Other plugin",
      },
      ...(binding === "bound"
        ? [
            {
              name: "OPENROUTER_API_KEY",
              value: key,
              source: { plugin: "provider-openrouter" },
              reason: "Bound OpenRouter connection",
            },
          ]
        : []),
    ];
    try {
      await runtime.startThread({
        providerId: "openrouter",
        bridgeLaunch: launch,
        threadId: "thread-private",
        projectId: "project-private",
        environmentId: "env",
        contributedEnv,
        options: fullRuntimeOptions,
      });
      const request = record.last("thread/start");
      expect(request?.params).toMatchObject({
        options: {
          envVars:
            binding === "bound"
              ? { OPENROUTER_API_KEY: key }
              : expect.not.objectContaining({
                  OPENROUTER_API_KEY: expect.anything(),
                }),
        },
      });
      const resolved = events.find(
        (event) => event.type === "provider.env-resolved",
      );
      expect(resolved).toBeDefined();
      expect(JSON.stringify(events)).not.toContain(key);
      expect(JSON.stringify(resolved)).not.toContain("ambient-key");
      expect(JSON.stringify(resolved)).not.toContain("project-key");
      if (binding === "bound")
        expect(resolved).toMatchObject({
          entries: expect.arrayContaining([
            {
              name: "OPENROUTER_API_KEY",
              source: { plugin: "provider-openrouter" },
              value: { masked: true },
              reason: "Bound OpenRouter connection",
            },
          ]),
        });
      await runtime.listModels({
        providerId: "openrouter",
        bridgeLaunch: launch,
        contributedEnv,
      });
      expect(record.last("model/list")?.params?.envVars).toEqual(
        binding === "bound" ? { OPENROUTER_API_KEY: key } : {},
      );
    } finally {
      await runtime.shutdown();
    }
  },
);
