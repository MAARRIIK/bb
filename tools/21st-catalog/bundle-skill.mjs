import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const defaultRepoRoot = fileURLToPath(new URL("../../", import.meta.url));
const sourcePaths = [
  "tools/21st-catalog/search.mjs",
  "tools/21st-catalog/catalog.mjs",
  "tools/21st-catalog/parse.mjs",
  "design/reference-catalogs/21st/catalog.jsonl",
  "design/reference-catalogs/21st/manifest.json",
];
const destinations = [
  "scripts/search.mjs",
  "scripts/catalog.mjs",
  "scripts/parse.mjs",
  "assets/catalog.jsonl",
  "assets/manifest.json",
];
const hash = (data) => createHash("sha256").update(data).digest("hex");

async function checkPath(target) {
  const absolute = path.resolve(target);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink())
        throw new Error(`Symlink is not allowed: ${current}`);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

function within(root, relative) {
  const target = path.resolve(root, relative);
  const suffix = path.relative(root, target);
  if (!suffix || suffix.startsWith(`..${path.sep}`) || suffix === ".." || path.isAbsolute(suffix))
    throw new Error("Path escapes its root");
  return target;
}

async function atomicWrite(target, data) {
  await checkPath(target);
  const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(data);
    await handle.close();
    handle = undefined;
    await checkPath(target);
    await rename(temporary, target);
  } finally {
    if (handle) await handle.close();
    await unlink(temporary).catch((error) => { if (error.code !== "ENOENT") throw error; });
  }
}

export async function bundleSkill({ repoRoot = defaultRepoRoot, skillRoot } = {}) {
  repoRoot = path.resolve(repoRoot);
  skillRoot = path.resolve(skillRoot ?? path.join(repoRoot, "distribution/personal-profile/skills/design-with-21st"));
  const sources = sourcePaths.map((source) => within(repoRoot, source));
  const targets = [...destinations, "assets/provenance.json"].map((destination) => within(skillRoot, destination));
  for (const source of sources) {
    const relative = path.relative(skillRoot, source);
    if (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
      throw new Error("Skill root overlaps source files");
  }
  for (const target of [...sources, skillRoot, ...targets]) await checkPath(target);
  const data = await Promise.all(sources.map((source) => readFile(source)));
  const original = "../../design/reference-catalogs/21st/catalog.jsonl";
  const search = data[0].toString("utf8");
  if (search.split(original).length !== 2) throw new Error("Expected exactly one catalog path in search.mjs");
  const bundled = [Buffer.from(search.replace(original, "../assets/catalog.jsonl")), ...data.slice(1)];
  const manifest = JSON.parse(data[4].toString("utf8"));
  const provenance = {
    generatedAt: new Date().toISOString(),
    catalogTimestamp: typeof manifest.generatedAt === "string" && !Number.isNaN(Date.parse(manifest.generatedAt)) ? new Date(manifest.generatedAt).toISOString() : null,
    files: sourcePaths.map((source, index) => ({
      source,
      sourceSha256: hash(data[index]),
      bundled: destinations[index],
      bundledSha256: hash(bundled[index]),
    })),
  };
  for (const directory of [skillRoot, path.join(skillRoot, "scripts"), path.join(skillRoot, "assets")]) {
    await checkPath(directory);
    await mkdir(directory, { recursive: true });
    await checkPath(directory);
  }
  for (let i = 0; i < bundled.length; i++) await atomicWrite(targets[i], bundled[i]);
  await atomicWrite(targets[5], `${JSON.stringify(provenance, null, 2)}\n`);
  return provenance;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  bundleSkill().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
