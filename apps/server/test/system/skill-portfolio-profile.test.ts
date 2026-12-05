import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { expect, it } from "vitest";
import {
  BUNDLED_PERSONAL_PROFILE_VERSION,
  PERSONAL_PROJECT_ID,
} from "@bb/domain";
import { createNodeBbSdk } from "@bb/sdk";
import { BUNDLED_PLUGINS } from "../../src/services/plugins/builtin-registry.js";
import { loadBundledPersonalProfile } from "../../src/services/system/bundled-personal-profile.js";
import { installPersonalProfileAssets } from "../../src/services/system/personal-profile-assets.js";
import { startTestServer } from "../helpers/test-app.js";
import { seedHostSession, seedPrimaryHost } from "../helpers/seed.js";

const auditReportSchema = z
  .object({
    inventory: z.array(z.object({ name: z.string() }).passthrough()),
    coverage: z
      .object({ evaluatedPairs: z.number(), exhaustive: z.boolean() })
      .passthrough(),
  })
  .passthrough();
const pluginId = "bb--skill-portfolio-audit";
const names = [
  "skill-portfolio-auditor",
  "design-critic",
  "design-feedback-collector",
  "skill-portfolio-cli",
];
const root = resolve(import.meta.dirname, "../../../..");
const catalogSchema = z.object({
  counts: z.object({
    catalogWithoutHermes: z.number(),
    hermes: z.number(),
    allEntries: z.number(),
    delivery: z.record(z.string(), z.number()),
  }),
  entries: z.array(
    z.object({
      name: z.string(),
      pluginId: z.string().nullable(),
      observedSha256: z.string().nullable(),
      releaseSha256: z.string().optional(),
      matchesLive: z.boolean().optional(),
      delivery: z.object({ kind: z.string(), path: z.string().optional() }),
    }),
  ),
});

it("keeps release registration, inventory counts, source hashes and licenses aligned without live claims", async () => {
  const profile = loadBundledPersonalProfile();
  const catalog = catalogSchema.parse(
    JSON.parse(
      await readFile(
        resolve(root, "distribution/personal-profile/skill-catalog.json"),
        "utf8",
      ),
    ),
  );
  const inventory = z
    .object({
      source_snapshot: z.string(),
      plugins: z.array(
        z.object({ id: z.string(), source: z.string(), enabled: z.boolean() }),
      ),
      skill_catalog: z.object({
        catalogWithoutHermes: z.number(),
        hermes: z.number(),
        allEntries: z.number(),
        delivery: z.record(z.string(), z.number()),
      }),
    })
    .parse(
      JSON.parse(
        await readFile(
          resolve(root, "distribution/personal-profile/inventory.json"),
          "utf8",
        ),
      ),
    );
  const counts: Record<string, number> = {};
  for (const entry of catalog.entries)
    counts[entry.delivery.kind] = (counts[entry.delivery.kind] ?? 0) + 1;
  expect(catalog.counts).toEqual({
    catalogWithoutHermes: catalog.entries.length - counts.native_hermes_skill,
    hermes: counts.native_hermes_skill,
    allEntries: catalog.entries.length,
    delivery: counts,
  });
  expect(inventory.skill_catalog).toEqual(catalog.counts);
  expect(profile.version).toBe(BUNDLED_PERSONAL_PROFILE_VERSION);
  expect(inventory.source_snapshot).toBe(`personal-profile/${profile.version}`);
  expect(profile.plugins.filter((entry) => entry.id === pluginId)).toEqual([
    { id: pluginId, enabled: true, settings: {} },
  ]);
  expect(inventory.plugins.filter((entry) => entry.id === pluginId)).toEqual([
    { id: pluginId, source: "builtin:skill-portfolio-audit", enabled: true },
  ]);
  expect(
    BUNDLED_PLUGINS.find((entry) => entry.pluginId === pluginId),
  ).toMatchObject({
    name: "skill-portfolio-audit",
    autoInstall: true,
    defaultEnabled: true,
  });
  for (const name of names) {
    const matches = catalog.entries.filter((entry) => entry.name === name);
    expect(matches).toHaveLength(1);
    const entry = matches[0]!;
    expect(entry.observedSha256).toBeNull();
    expect(entry.matchesLive).toBe(false);
    expect(entry.delivery.path).toBeDefined();
    const source = await readFile(resolve(root, entry.delivery.path!));
    expect(entry.releaseSha256).toBe(
      createHash("sha256").update(source).digest("hex"),
    );
    if (name !== "skill-portfolio-cli") {
      const dir = resolve(root, "distribution/personal-profile/skills", name);
      expect(
        (await readFile(resolve(dir, "LICENSE"), "utf8")).length,
      ).toBeGreaterThan(500);
      expect(
        await readFile(resolve(dir, "references/PROVENANCE.md"), "utf8"),
      ).toMatch(/[a-f0-9]{40}/);
      if (name !== "skill-portfolio-auditor")
        expect(await readFile(resolve(dir, "NOTICE"), "utf8")).toContain(
          "Sergey",
        );
    } else {
      expect(entry.pluginId).toBe(pluginId);
    }
  }
});

it("installs the bundled plugin in a temporary server and discovers and executes its catalog through SDK and CLI", async () => {
  const server = await startTestServer({ seedFirstPartyProviders: false });
  try {
    const { host } = seedHostSession(server.deps);
    seedPrimaryHost(server.deps, host.id);
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const sdk = createNodeBbSdk({ baseUrl: server.baseUrl });
    await installPersonalProfileAssets({
      dataDir: server.config.dataDir,
      resourcesRoot: resolve(root, "distribution/personal-profile"),
    });
    const installed = await sdk.plugins.install({
      source: "builtin:skill-portfolio-audit",
    });
    expect(installed).toMatchObject({
      id: pluginId,
      enabled: true,
      status: "running",
    });
    const methods = await sdk.plugins.experimental_discoverRpc({ pluginId });
    expect(methods.some((entry) => entry.method === "audit")).toBe(true);
    const report = await sdk.plugins.callRpc({
      pluginId,
      method: "audit",
      input: { projectId: PERSONAL_PROJECT_ID, maxPairs: 0 },
      outputSchema: auditReportSchema,
    });
    for (const name of names)
      expect(
        report.inventory.filter((entry) => entry.name === name),
      ).toHaveLength(1);
    expect(report.coverage).toMatchObject({
      evaluatedPairs: 0,
      exhaustive: false,
    });
    expect(server.pluginService.listCliContributions()).toContainEqual(
      expect.objectContaining({ pluginId, name: "skill-portfolio" }),
    );
    const response = await fetch(
      `${server.baseUrl}/api/v1/plugins/${pluginId}/cli`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          argv: ["audit", PERSONAL_PROJECT_ID, "--max-pairs", "0"],
        }),
      },
    );
    expect(response.status).toBe(200);
    const cli = z
      .object({ exitCode: z.number(), stdout: z.string() })
      .parse(await response.json());
    expect(cli.exitCode).toBe(0);
    expect(auditReportSchema.parse(JSON.parse(cli.stdout))).toEqual(report);
  } finally {
    await server.close();
  }
}, 60_000);
