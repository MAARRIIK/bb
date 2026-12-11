import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface AssetState {
  version: 1;
  files: Record<string, string>;
}

interface InstallOptions {
  dataDir: string;
  resourcesRoot?: string;
}

const digest = (content: Uint8Array): string =>
  createHash("sha256").update(content).digest("hex");

async function readOptional(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function safePath(root: string, target: string): Promise<void> {
  const rel = relative(root, target);
  if (
    rel === ".." ||
    rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(rel)
  )
    throw new Error(`Unsafe asset path: ${target}`);
  let current = root;
  for (const part of ["", ...rel.split(/[\\/]/).filter(Boolean)]) {
    if (part) current = join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink())
        throw new Error(`Symlink in asset path: ${current}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

async function files(root: string, directory = root): Promise<string[]> {
  await safePath(root, directory);
  const result: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Symlink in assets: ${path}`);
    if (entry.isDirectory()) result.push(...(await files(root, path)));
    else if (entry.isFile()) result.push(path);
    else throw new Error(`Unsupported asset: ${path}`);
  }
  return result;
}

async function atomicWrite(
  path: string,
  content: Uint8Array,
  mode = 0o600,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${randomUUID()}`;
  await writeFile(temporary, content, { mode });
  await rename(temporary, path);
}

function defaultResourcesRoot(): string {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const bundled = join(moduleDir, "personal-profile-assets");
  if (existsSync(bundled)) return bundled;
  return resolve(moduleDir, "../../../../../distribution/personal-profile");
}

export async function bundledPersonalProfileSkillNames(): Promise<
  ReadonlySet<string>
> {
  const root = join(defaultResourcesRoot(), "skills");
  return new Set(
    (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name),
  );
}

export async function installPersonalProfileAssets(
  options: InstallOptions,
): Promise<{ installed: string[]; preserved: string[]; registryPath: string }> {
  const dataDir = resolve(options.dataDir);
  const resourcesRoot = resolve(
    options.resourcesRoot ?? defaultResourcesRoot(),
  );
  const statePath = join(dataDir, "personal-profile", "assets-state.json");
  const backupRoot = join(dataDir, "personal-profile", "asset-backups");
  await safePath(dataDir, statePath);
  const stateBytes = await readOptional(statePath);
  const parsed: unknown = stateBytes
    ? JSON.parse(stateBytes.toString("utf8"))
    : { version: 1, files: {} };
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("version" in parsed) ||
    parsed.version !== 1 ||
    !("files" in parsed) ||
    !parsed.files ||
    typeof parsed.files !== "object" ||
    Array.isArray(parsed.files)
  )
    throw new Error("Invalid personal profile asset state");
  const state = parsed as AssetState;
  const installed: string[] = [];
  const preserved: string[] = [];
  async function install(
    root: string,
    destination: string,
    content: Buffer,
    mode = 0o600,
  ): Promise<void> {
    await safePath(root, destination);
    const current = await readOptional(destination);
    const hash = digest(content);
    if (
      current &&
      digest(current) !== hash &&
      digest(current) !== state.files[destination]
    ) {
      preserved.push(destination);
      return;
    }
    if (!current || digest(current) !== hash) {
      if (current) {
        const backup = join(
          backupRoot,
          `${digest(Buffer.from(destination))}-${digest(current)}`,
        );
        await safePath(dataDir, backup);
        await atomicWrite(backup, current);
      }
      await atomicWrite(destination, content, mode);
      installed.push(destination);
    }
    state.files[destination] = hash;
    await safePath(dataDir, statePath);
    await atomicWrite(
      statePath,
      Buffer.from(JSON.stringify(state, null, 2) + "\n"),
    );
  }
  const skillCatalogPath = join(resourcesRoot, "skill-catalog.json");
  if (existsSync(skillCatalogPath)) {
    await safePath(resourcesRoot, skillCatalogPath);
    await install(
      dataDir,
      join(dataDir, "personal-profile", "skill-catalog.json"),
      await readFile(skillCatalogPath),
    );
  }
  const skillRoot = join(resourcesRoot, "skills");
  await safePath(dataDir, join(dataDir, "skills"));
  for (const source of await files(skillRoot)) {
    const rel = relative(skillRoot, source);
    const destination = join(dataDir, "skills", rel);
    const skillDirectory = join(dataDir, "skills", rel.split(/[\\/]/)[0]!);
    const existing = await lstat(skillDirectory).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    });
    if (existing?.isSymbolicLink()) {
      preserved.push(destination);
      continue;
    }
    await install(
      dataDir,
      destination,
      await readFile(source),
      (await stat(source)).mode & 0o111 ? 0o700 : 0o600,
    );
  }
  const helperRoot = join(resourcesRoot, "on-demand-mcp");
  if (existsSync(helperRoot)) {
    for (const source of await files(helperRoot))
      await install(
        dataDir,
        join(dataDir, "tools", "on-demand-mcp", relative(helperRoot, source)),
        await readFile(source),
      );
  }
  const toolsRoot = join(dataDir, "tools", "profile");
  const toolScript = join(resourcesRoot, "tools.mjs");
  const toolCatalog = join(resourcesRoot, "cli-catalog.json");
  if (existsSync(toolScript) && existsSync(toolCatalog)) {
    await safePath(resourcesRoot, toolScript);
    await safePath(resourcesRoot, toolCatalog);
    await install(
      dataDir,
      join(toolsRoot, "tools.mjs"),
      await readFile(toolScript),
    );
    await install(
      dataDir,
      join(toolsRoot, "cli-catalog.json"),
      await readFile(toolCatalog),
    );
    const catalog: unknown = JSON.parse(await readFile(toolCatalog, "utf8"));
    if (
      !catalog ||
      typeof catalog !== "object" ||
      !("tools" in catalog) ||
      !catalog.tools ||
      typeof catalog.tools !== "object" ||
      Array.isArray(catalog.tools)
    )
      throw new Error("Invalid tool catalog");
    const quote = (value: string): string =>
      "'" + value.replaceAll("'", "'\"'\"'") + "'";
    const npmRoot = dirname(
      createRequire(import.meta.url).resolve("npm/package.json"),
    ).replaceAll("app.asar/", "app.asar.unpacked/");
    const runtimeCommands = {
      node: `ELECTRON_RUN_AS_NODE=1 exec ${quote(process.execPath)} "$@"`,
      npm: `ELECTRON_RUN_AS_NODE=1 exec ${quote(process.execPath)} ${quote(join(npmRoot, "bin", "npm-cli.js"))} "$@"`,
      npx: `ELECTRON_RUN_AS_NODE=1 exec ${quote(process.execPath)} ${quote(join(npmRoot, "bin", "npx-cli.js"))} "$@"`,
    };
    for (const [name, command] of Object.entries(runtimeCommands)) {
      await install(
        dataDir,
        join(dataDir, "bin", name),
        Buffer.from(`#!/bin/sh\n${command}\n`),
        0o700,
      );
    }
    for (const name of Object.keys(catalog.tools)) {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(name))
        throw new Error("Invalid CLI tool name");
      const binary = join(dataDir, "bin", name);
      const wrapper = [
        "#!/bin/sh",
        'if [ "${AI_IDE_PROFILE_INSPECT:-}" = 1 ]; then exit 127; fi',
        `if [ "\${AI_IDE_LAZY_TOOL:-}" = ${quote(name)} ]; then exit 127; fi`,
        `export AI_IDE_LAZY_TOOL=${quote(name)}`,
        `ELECTRON_RUN_AS_NODE=1 ${quote(process.execPath)} ${quote(join(toolsRoot, "tools.mjs"))} --install ${quote(name)} --data-dir ${quote(dataDir)} >&2 || exit $?`,
        "unset AI_IDE_LAZY_TOOL",
        `exec ${quote(binary)} "$@"`,
        "",
      ].join("\n");
      await install(dataDir, binary, Buffer.from(wrapper), 0o700);
    }
  }
  const registryPath = join(dataDir, "mcp.json");
  await safePath(resourcesRoot, join(resourcesRoot, "mcp.json"));
  const registry: unknown = JSON.parse(
    (await readFile(join(resourcesRoot, "mcp.json"))).toString("utf8"),
  );
  if (
    !registry ||
    typeof registry !== "object" ||
    !("servers" in registry) ||
    !registry.servers ||
    typeof registry.servers !== "object" ||
    Array.isArray(registry.servers)
  )
    throw new Error("Invalid bundled MCP registry");
  const servers = Object.fromEntries(
    Object.entries(registry.servers).map(([name, config]) => {
      if (!config || typeof config !== "object" || Array.isArray(config))
        throw new Error(`Invalid MCP server: ${name}`);
      return [name, { ...config, enabled: false }];
    }),
  );
  await safePath(dataDir, registryPath);
  const existing = await readOptional(registryPath);
  if (!existing)
    await install(
      dataDir,
      registryPath,
      Buffer.from(JSON.stringify({ servers }, null, 2) + "\n"),
    );
  else {
    const current: unknown = JSON.parse(existing.toString("utf8"));
    if (
      !current ||
      typeof current !== "object" ||
      !("servers" in current) ||
      !current.servers ||
      typeof current.servers !== "object" ||
      Array.isArray(current.servers)
    )
      throw new Error("Invalid existing MCP registry");
    const merged = { ...current, servers: { ...servers, ...current.servers } };
    if (
      Object.keys(merged.servers).length !== Object.keys(current.servers).length
    ) {
      const content = Buffer.from(JSON.stringify(merged, null, 2) + "\n");
      const backup = join(
        backupRoot,
        `${digest(Buffer.from(registryPath))}-${digest(existing)}`,
      );
      await safePath(dataDir, backup);
      await atomicWrite(backup, existing);
      await atomicWrite(registryPath, content);
      installed.push(registryPath);
    } else preserved.push(registryPath);
  }
  return { installed, preserved, registryPath };
}
