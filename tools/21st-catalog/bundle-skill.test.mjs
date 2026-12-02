import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile, copyFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { bundleSkill } from "./bundle-skill.mjs";

const exec = promisify(execFile);
const sourceDir = path.dirname(fileURLToPath(import.meta.url));

async function fixture(t) {
  const root = await mkdtemp(path.join(await realpath(os.tmpdir()), "bundle-skill-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repoRoot = path.join(root, "repo");
  const toolDir = path.join(repoRoot, "tools/21st-catalog");
  const catalogDir = path.join(repoRoot, "design/reference-catalogs/21st");
  const skillRoot = path.join(root, "installed/skill");
  await mkdir(toolDir, { recursive: true });
  await mkdir(catalogDir, { recursive: true });
  await mkdir(skillRoot, { recursive: true });
  for (const name of ["search.mjs", "catalog.mjs", "parse.mjs"])
    await copyFile(path.join(sourceDir, name), path.join(toolDir, name));
  const catalog = `${JSON.stringify({ url: "https://21st.dev/@a/components/button", kind: "item", sections: ["components"], title: "Blue button" })}\n`;
  await writeFile(path.join(catalogDir, "catalog.jsonl"), catalog);
  await writeFile(path.join(catalogDir, "manifest.json"), JSON.stringify({ generatedAt: "2026-01-01T00:00:00.000Z" }));
  await writeFile(path.join(skillRoot, "SKILL.md"), "keep me");
  return { root, repoRoot, skillRoot, catalogDir, catalog };
}

test("bundles a portable snapshot and refreshes it without changing other files", async (t) => {
  const f = await fixture(t);
  const result = await bundleSkill(f);
  assert.equal(result.catalogTimestamp, "2026-01-01T00:00:00.000Z");
  assert.equal(result.files.length, 5);
  const run = () => exec(process.execPath, [path.join(f.skillRoot, "scripts/search.mjs"), "button"], { cwd: f.root });
  assert.equal(JSON.parse((await run()).stdout)[0].title, "Blue button");
  assert.equal(await readFile(path.join(f.catalogDir, "catalog.jsonl"), "utf8"), f.catalog);
  const changed = f.catalog.replace("Blue button", "Red button");
  await writeFile(path.join(f.catalogDir, "catalog.jsonl"), changed);
  await bundleSkill(f);
  assert.equal(JSON.parse((await run()).stdout)[0].title, "Red button");
  assert.equal(await readFile(path.join(f.skillRoot, "SKILL.md"), "utf8"), "keep me");
  const provenance = JSON.parse(await readFile(path.join(f.skillRoot, "assets/provenance.json"), "utf8"));
  assert.match(provenance.files[0].sourceSha256, /^[a-f0-9]{64}$/);
  assert.notEqual(provenance.files[0].sourceSha256, provenance.files[0].bundledSha256);
  assert.ok(!JSON.stringify(provenance).includes(f.root));
});

test("rejects symlinks in source and destination paths", async (t) => {
  const f = await fixture(t);
  const source = path.join(f.catalogDir, "catalog.jsonl");
  await rm(source);
  await symlink(path.join(f.catalogDir, "manifest.json"), source);
  await assert.rejects(bundleSkill(f), /Symlink/);
  await rm(source);
  await writeFile(source, f.catalog);
  await symlink(f.root, path.join(f.skillRoot, "scripts"));
  await assert.rejects(bundleSkill(f), /Symlink/);
});

test("rejects unexpected search source before writing a bundle", async (t) => {
  const f = await fixture(t);
  await writeFile(path.join(f.repoRoot, "tools/21st-catalog/search.mjs"), "unexpected");
  await assert.rejects(bundleSkill(f), /exactly one/);
  await assert.rejects(readFile(path.join(f.skillRoot, "assets/catalog.jsonl")), { code: "ENOENT" });
});
