import { describe, expect, it } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "./server.js";
import { auditReportSchema } from "./audit.js";

const entries = [
  {
    id: "skill-a",
    name: "review",
    description: "Review visual hierarchy contrast",
    providers: ["codex"],
    scope: "bb-user" as const,
    pluginId: null,
    filePath: "/fixture/a/SKILL.md",
    manageable: true,
    registrySkillId: null,
  },
  {
    id: "skill-b",
    name: "review",
    description: null,
    providers: ["codex"],
    scope: "bb-user" as const,
    pluginId: null,
    filePath: "/fixture/b/SKILL.md",
    manageable: true,
    registrySkillId: null,
  },
];

describe("CLI and SDK RPC", () => {
  it("uses the same scoped catalog and report through CLI and RPC, with no writes or content reads", async () => {
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb--skill-portfolio-audit",
      sdk: { skills: { list: async () => ({ skills: entries }) } },
    });
    try {
      plugin(bb);
      const rpc = await harness.behavior.callRpc("audit", {
        projectId: "p",
        environmentId: "e",
        maxPairs: 1,
      });
      const cli = await harness.behavior.runCli([
        "audit",
        "p",
        "--environment",
        "e",
        "--max-pairs",
        "1",
      ]);
      expect(cli.exitCode).toBe(0);
      expect(JSON.parse(cli.stdout!)).toEqual(rpc);
      expect(auditReportSchema.parse(rpc).candidates[0]!.reasons).toContain(
        "same-invocation-name",
      );
      expect(harness.inspection.sdk.calls.map((call) => call.path)).toEqual([
        "skills.list",
        "skills.list",
      ]);
      expect(harness.inspection.sdk.callsTo("skills.list")).toEqual([
        [{ projectId: "p", environmentId: "e" }],
        [{ projectId: "p", environmentId: "e" }],
      ]);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("defaults the project scope and pair budget once at the boundary", async () => {
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb--skill-portfolio-audit",
      sdk: { skills: { list: async () => ({ skills: [] }) } },
    });
    try {
      plugin(bb);
      const result = auditReportSchema.parse(
        await harness.behavior.callRpc("audit", { projectId: "p" }),
      );
      expect(result.scope).toEqual({ projectId: "p", environmentId: null });
      expect(harness.inspection.sdk.callsTo("skills.list")[0]!).toEqual([
        { projectId: "p", environmentId: null },
      ]);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("rejects invalid CLI/RPC requests before reading the catalog", async () => {
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb--skill-portfolio-audit",
    });
    try {
      plugin(bb);
      for (const value of ["-1", "20001", "1.5", "abc", "Infinity"]) {
        const result = await harness.behavior.runCli([
          "audit",
          "p",
          "--max-pairs",
          value,
        ]);
        expect(result.exitCode).not.toBe(0);
      }
      await expect(
        harness.behavior.callRpc("audit", { projectId: "p", root: "/private" }),
      ).rejects.toThrow();
      expect(harness.inspection.sdk.calls).toHaveLength(0);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("propagates unavailable catalog failures without reporting a clean empty audit", async () => {
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb--skill-portfolio-audit",
      sdk: {
        skills: {
          list: async () => {
            throw new Error("catalog unavailable");
          },
        },
      },
    });
    try {
      plugin(bb);
      await expect(
        harness.behavior.callRpc("audit", { projectId: "p" }),
      ).rejects.toThrow("catalog unavailable");
      const cli = await harness.behavior.runCli(["audit", "p"]);
      expect(cli.exitCode).not.toBe(0);
      expect(cli.stderr).toContain("catalog unavailable");
    } finally {
      await harness.lifecycle.dispose();
    }
  });
});
