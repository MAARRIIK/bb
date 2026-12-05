import { cp, mkdir, mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { readPluginManifest } from "../../apps/server/src/services/plugins/manifest.js";
import { auditReportSchema } from "./audit.js";
import { installPersonalProfileAssets } from "../../apps/server/src/services/system/personal-profile-assets.js";
import {
  resolveSkillCatalogEntries,
  SkillTreeRegistry,
} from "../../apps/server/src/services/skills/injected-skills.js";

describe("staged profile catalog discovery", () => {
  it("discovers all three shipped skills through the existing catalog and the plugin command reference", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "portfolio-catalog-"));
    const warnings: unknown[] = [];
    const logger = {
      debug() {},
      info() {},
      error() {},
      warn(...args: unknown[]) {
        warnings.push(args);
      },
    };
    try {
      const root = path.resolve(
        __dirname,
        "../../distribution/personal-profile/skills",
      );
      const entries = await resolveSkillCatalogEntries(logger, {
        dataDir,
        additionalSkillsRootPaths: [root],
        pluginSkillRoots: [
          {
            pluginId: "bb--skill-portfolio-audit",
            rootPath: path.join(__dirname, "skills"),
          },
        ],
        skillTreeRegistry: new SkillTreeRegistry(),
      });
      for (const name of [
        "skill-portfolio-auditor",
        "design-critic",
        "design-feedback-collector",
      ]) {
        const selected = entries.filter(
          (entry) => entry.runtimeSource.name === name,
        );
        expect(selected).toHaveLength(1);
        expect(selected[0]!.provenance).toEqual({ kind: "user" });
        expect(selected[0]!.runtimeSource.description.length).toBeGreaterThan(
          40,
        );
        expect(selected[0]!.runtimeSource.kind).toBe("tree");
        const content = await readFile(
          path.join(root, name, "SKILL.md"),
          "utf8",
        );
        expect(content).toContain(`name: ${name}`);
        for (const match of content.matchAll(/\]\((references\/[^)]+)\)/g)) {
          expect(
            (await readFile(path.join(root, name, match[1]!), "utf8")).length,
          ).toBeGreaterThan(0);
        }
      }
      expect(
        entries.some(
          (entry) => entry.runtimeSource.name === "design-with-21st",
        ),
      ).toBe(true);
      expect(
        entries.find(
          (entry) => entry.runtimeSource.name === "skill-portfolio-cli",
        )!.provenance,
      ).toEqual({ kind: "plugin", pluginId: "bb--skill-portfolio-audit" });
      expect(
        warnings.filter((warning) =>
          JSON.stringify(warning).match(
            /skill-portfolio|design-critic|design-feedback-collector/,
          ),
        ),
      ).toEqual([]);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
  it("delivers the selected skill trees with the real profile asset installer, then discovers them", async () => {
    const temporary = await mkdtemp(path.join(tmpdir(), "portfolio-assets-"));
    const resourcesRoot = path.join(temporary, "resources");
    const dataDir = path.join(temporary, "data");
    const names = [
      "skill-portfolio-auditor",
      "design-critic",
      "design-feedback-collector",
    ];
    try {
      await mkdir(path.join(resourcesRoot, "skills"), { recursive: true });
      await writeFile(
        path.join(resourcesRoot, "mcp.json"),
        JSON.stringify({ servers: {} }),
      );
      for (const name of names) {
        await cp(
          path.resolve(
            __dirname,
            "../../distribution/personal-profile/skills",
            name,
          ),
          path.join(resourcesRoot, "skills", name),
          { recursive: true },
        );
      }
      const installed = await installPersonalProfileAssets({
        dataDir,
        resourcesRoot,
      });
      expect(installed.preserved).toEqual([]);
      const entries = await resolveSkillCatalogEntries(
        {
          debug() {},
          info() {},
          warn() {},
          error() {},
        },
        { dataDir, skillTreeRegistry: new SkillTreeRegistry() },
      );
      expect(entries.map((entry) => entry.runtimeSource.name).sort()).toEqual(
        [...names].sort(),
      );
      for (const name of names) {
        expect(installed.installed).toContain(
          path.join(dataDir, "skills", name, "SKILL.md"),
        );
        expect(
          await readFile(path.join(dataDir, "skills", name, "LICENSE"), "utf8"),
        ).toEqual(
          await readFile(
            path.join(resourcesRoot, "skills", name, "LICENSE"),
            "utf8",
          ),
        );
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });
  it("loads the actual prepared runtime manifest and executes its CLI with the SDK host", async () => {
    const runtimeRoot = path.join(__dirname, ".bundled-runtime");
    const manifest = await readPluginManifest(runtimeRoot);
    expect(manifest.id).toBe("bb--skill-portfolio-audit");
    expect(manifest.branding.icon).toBe("ListChecks");
    expect(manifest.skillNames).toEqual(["skill-portfolio-cli"]);
    const { default: bundledPlugin } =
      await import("./.bundled-runtime/dist/server.js");
    const { bb, harness } = createFakePluginHost({
      pluginId: manifest.id,
      sdk: { skills: { list: async () => ({ skills: [] }) } },
    });
    try {
      await bundledPlugin(bb);
      const result = await harness.behavior.runCli([
        "audit",
        "fixture-project",
        "--max-pairs",
        "0",
      ]);
      expect(result.exitCode).toBe(0);
      expect(
        auditReportSchema.parse(JSON.parse(result.stdout)).coverage,
      ).toMatchObject({
        catalogEntries: 0,
        evaluatedPairs: 0,
        exhaustive: true,
      });
    } finally {
      await harness.lifecycle.dispose();
    }
  });
});
