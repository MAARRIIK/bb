import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const moduleDir = dirname(fileURLToPath(import.meta.url));
const catalog = JSON.parse(
  await readFile(join(moduleDir, "cli-catalog.json"), "utf8"),
);
const args = process.argv.slice(2);
const value = (name, fallback) => {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  const result = args[index + 1];
  if (!result || result.startsWith("--")) throw new Error(`Missing ${name}`);
  return result;
};
const dataDirArg = value("--data-dir", process.env.BB_DATA_DIR);
if (!dataDirArg) throw new Error("Pass --data-dir or set BB_DATA_DIR");
const dataDir = resolve(dataDirArg);
const binDir = join(dataDir, "bin");
const command = args.find((arg) =>
  ["--status", "--install", "--install-all", "--run"].includes(arg),
);

function platformKey() {
  if (process.platform === "linux" && process.arch === "x64")
    return "linux-x64";
  if (process.platform === "darwin" && process.arch === "arm64")
    return "darwin-arm64";
  return null;
}

function run(commandName, commandArgs, options = {}) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(commandName, commandArgs, {
      stdio: options.capture ? ["ignore", "pipe", "pipe"] : "ignore",
      env:
        options.env ??
        (options.capture
          ? { ...process.env, AI_IDE_PROFILE_INSPECT: "1" }
          : process.env),
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(
      () => child.kill("SIGTERM"),
      options.timeout ?? 30_000,
    );
    if (options.capture) {
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
    }
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0)
        reject(new Error(options.message ?? `${commandName} failed`));
      else resolveRun({ stdout, stderr });
    });
  });
}

function versionArgs(name) {
  if (name === "kubectl") return ["version", "--client", "-o", "json"];
  if (name === "helm") return ["version", "--short"];
  if (name === "terraform") return ["version"];
  return ["--version"];
}

function versionAtLeast(version, minimum) {
  if (!version) return false;
  const current = version.split(".").map(Number);
  const required = minimum.split(".").map(Number);
  for (let index = 0; index < required.length; index += 1) {
    if (current[index] > required[index]) return true;
    if (current[index] < required[index]) return false;
  }
  return true;
}

function parseVersion(name, output) {
  const patterns = {
    codex: /codex-cli\s+v?(\d+\.\d+\.\d+)/i,
    docker: /Docker version\s+(\d+\.\d+\.\d+)/i,
    kubectl:
      /(?:gitVersion["']?\s*:\s*["']?v?|Client Version:\s*v?)(\d+\.\d+\.\d+)/i,
    helm: /v(\d+\.\d+\.\d+)/,
    terraform: /Terraform v(\d+\.\d+\.\d+)/,
    gh: /gh version\s+(\d+\.\d+\.\d+)/i,
    glab: /glab(?:\s+version)?\s+(\d+\.\d+\.\d+)/i,
    node: /v(\d+\.\d+\.\d+)/,
    npm: /(\d+\.\d+\.\d+)/,
    ctx7: /(\d+\.\d+\.\d+)/,
    tvly: /(\d+\.\d+\.\d+)/,
    dockerMcp: /(?:version|v)\s*[:=]?\s*v?(\d+\.\d+\.\d+)/i,
    terraformMcp: /(?:version|v)\s*[:=]?\s*v?(\d+\.\d+\.\d+)/i,
  };
  return output.match(patterns[name])?.[1] ?? null;
}

async function inspectVersionOutput(path, args) {
  try {
    const { stdout, stderr } = await run(path, args, {
      capture: true,
      timeout: 8_000,
    });
    return `${stdout}\n${stderr}`;
  } catch {
    return null;
  }
}

let commandIndexPromise;
async function findCommand(commandName) {
  commandIndexPromise ??= (async () => {
    const names = [
      ...Object.keys(catalog.tools),
      "node",
      "npm",
      "npx",
      ...Object.values(catalog.mcpPrerequisites.servers).flatMap((server) =>
        server.binary ? [server.binary] : [],
      ),
    ];
    const allowedNames = [...new Set(names)].filter((name) =>
      /^[a-zA-Z0-9._-]+$/.test(name),
    );
    const script = `for name in ${allowedNames.join(" ")}; do path=$(command -v "$name" 2>/dev/null) || continue; printf '%s\t%s\n' "$name" "$path"; done`;
    try {
      const { stdout } = await run("/bin/sh", ["-c", script], {
        capture: true,
        timeout: 5_000,
      });
      return new Map(
        stdout
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => {
            const separator = line.indexOf("\t");
            return [line.slice(0, separator), line.slice(separator + 1)];
          }),
      );
    } catch {
      return new Map();
    }
  })();
  return (await commandIndexPromise).get(commandName) ?? null;
}

async function inspectBinary(path, name) {
  try {
    const { stdout, stderr } = await run(path, versionArgs(name), {
      capture: true,
      timeout: 8_000,
      message: "Version probe failed",
    });
    return parseVersion(name, `${stdout}\n${stderr}`);
  } catch {
    return null;
  }
}

async function status() {
  const platform = platformKey();
  const rows = [];
  for (const [name, tool] of Object.entries(catalog.tools)) {
    const bundledPath = join(binDir, name);
    const bundledVersion = await inspectBinary(bundledPath, name);
    const globalPath = bundledVersion ? null : await findCommand(name);
    const availableVersion = globalPath
      ? await inspectBinary(globalPath, name)
      : null;
    const source = platform ? tool.platformSources?.[platform] : null;
    const supported =
      tool.installable !== false &&
      (tool.kind === "npm" || Boolean(source?.url));
    rows.push({
      name,
      catalogVersion: tool.version,
      installedVersion: bundledVersion,
      bundled: Boolean(bundledVersion),
      ready: bundledVersion === tool.version,
      availableVersion: availableVersion ?? bundledVersion,
      available: Boolean(availableVersion ?? bundledVersion),
      installSupported: supported,
      platform: platform ?? "unsupported",
      capabilities: tool.capabilities,
      auth: "not_checked",
      source: tool.source,
      limitation:
        name === "docker"
          ? "Installs the Docker CLI client only; daemon/containerd are never installed or started."
          : null,
    });
  }
  const nodePath = await findCommand("node");
  const npmPath = await findCommand("npm");
  const nodeVersion = nodePath
    ? parseVersion(
        "node",
        (await inspectVersionOutput(nodePath, ["--version"])) ?? "",
      )
    : null;
  const npmVersion = npmPath
    ? parseVersion(
        "npm",
        (await inspectVersionOutput(npmPath, ["--version"])) ?? "",
      )
    : null;
  const mcpServers = [];
  for (const [name, server] of Object.entries(
    catalog.mcpPrerequisites.servers,
  )) {
    if (server.package) {
      const packageEntry = join(
        dataDir,
        "tools",
        "mcp",
        name,
        "node_modules",
        ".bin",
        server.package.split("/").at(-1),
      );
      const installed = await lstat(packageEntry).then(
        () => true,
        () => false,
      );
      mcpServers.push({
        name,
        package: server.package,
        pinnedVersion: server.version,
        installed,
        ready: false,
        launchCommand: ["npx", "--yes", `${server.package}@${server.version}`],
        capabilities: ["stdio_mcp_server"],
        auth: server.auth,
        source: server.source,
      });
      continue;
    }
    if (name === "docker-mcp") {
      let installedVersion = null;
      try {
        const { stdout, stderr } = await run("docker", ["mcp", "version"], {
          capture: true,
          timeout: 8_000,
        });
        installedVersion = parseVersion("dockerMcp", `${stdout}\n${stderr}`);
      } catch {}
      mcpServers.push({
        name,
        installed: Boolean(installedVersion),
        installedVersion,
        available: Boolean(installedVersion),
        ready: false,
        runtimeStatus: "not_probed",
        capabilities: ["docker_mcp_toolkit"],
        auth: server.auth,
        source: server.source,
        limitation: installedVersion
          ? "Toolkit command exists; engine/service readiness was not checked."
          : "Docker CLI alone does not provide the MCP Toolkit command.",
      });
      continue;
    }
    const binaryPath = await findCommand(server.binary);
    const installedVersion = binaryPath
      ? await inspectBinary(binaryPath, "terraformMcp")
      : null;
    mcpServers.push({
      name,
      installed: Boolean(binaryPath),
      installedVersion,
      ready: Boolean(binaryPath),
      capabilities: ["terraform_mcp_stdio_server"],
      auth: server.auth,
      source: server.source,
      limitation: binaryPath
        ? null
        : "Separate stdio MCP executable is not installed; Terraform CLI is not a substitute.",
    });
  }
  return {
    dataDir,
    platform: platform ?? "unsupported",
    prerequisites: {
      node: {
        installed: Boolean(nodeVersion),
        compatible: versionAtLeast(
          nodeVersion,
          catalog.mcpPrerequisites.node.minimum,
        ),
        version: nodeVersion,
        minimum: catalog.mcpPrerequisites.node.minimum,
      },
      npm: {
        installed: Boolean(npmVersion),
        compatible: Boolean(npmVersion),
        version: npmVersion,
      },
    },
    tools: rows,
    mcpServers,
  };
}

async function fetchToFile(url, destination) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body || !response.url.startsWith("https://"))
    throw new Error("Official download request failed");
  await pipeline(
    response.body,
    await import("node:fs").then(({ createWriteStream }) =>
      createWriteStream(destination, { mode: 0o600 }),
    ),
  );
  return response.url;
}

async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function parseExpectedChecksum(content, checksumFormat, archiveUrl) {
  const filename = new URL(archiveUrl).pathname.split("/").at(-1);
  if (checksumFormat === "raw") {
    const match = content.trim().match(/^([a-f\d]{64})$/i);
    return match?.[1].toLowerCase() ?? null;
  }
  for (const line of content.split(/\r?\n/)) {
    const match = line.trim().match(/^([a-f\d]{64})\s+\*?(.+)$/i);
    if (match?.[2].trim() === filename) return match[1].toLowerCase();
  }
  return null;
}

async function checksum(source, archiveUrl, archivePath) {
  let expected = source.sha256 ?? null;
  if (source.checksumFormat !== "pinned") {
    const response = await fetch(source.checksum, { redirect: "follow" });
    if (!response.ok || !response.url.startsWith("https://"))
      throw new Error("Official checksum request failed");
    expected = parseExpectedChecksum(
      await response.text(),
      source.checksumFormat,
      archiveUrl,
    );
  }
  if (!expected || (await sha256(archivePath)) !== expected)
    throw new Error("Downloaded file failed SHA-256 verification");
}

function ensureArchivePaths(output) {
  for (const item of output.split(/\r?\n/).filter(Boolean)) {
    const normalized = item.replaceAll("\\", "/");
    if (
      normalized.startsWith("/") ||
      normalized.split("/").some((part) => part === "..")
    )
      throw new Error("Unsafe path in official archive");
  }
}

async function extractArchive(archive, destination, onlyMember = null) {
  await mkdir(destination, { recursive: true });
  if (archive.endsWith(".zip")) {
    const listing = await run("unzip", ["-Z1", archive], {
      capture: true,
      message: "Archive listing failed",
    });
    ensureArchivePaths(listing.stdout);
    await run("unzip", ["-q", archive, "-d", destination], {
      message: "Archive extraction failed",
    });
    return;
  }
  const listing = await run("tar", ["-tzf", archive], {
    capture: true,
    message: "Archive listing failed",
  });
  ensureArchivePaths(listing.stdout);
  if (onlyMember && !listing.stdout.split(/\r?\n/).includes(onlyMember))
    throw new Error(
      "Expected client executable was missing from official archive",
    );
  await run(
    "tar",
    ["-xzf", archive, "-C", destination, ...(onlyMember ? [onlyMember] : [])],
    {
      message: "Archive extraction failed",
    },
  );
}

async function locateBinary(root, name) {
  const pending = [root];
  while (pending.length) {
    const current = pending.pop();
    const { readdir } = await import("node:fs/promises");
    for (const item of await readdir(current, { withFileTypes: true })) {
      const target = join(current, item.name);
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) pending.push(target);
      else if (item.isFile() && item.name === name) return target;
    }
  }
  return null;
}

async function installNpm(name, tool, stage) {
  const packageDir = join(stage, "npm");
  await run(
    "npm",
    [
      "install",
      "--prefix",
      packageDir,
      "--no-audit",
      "--no-fund",
      "--registry=https://registry.npmjs.org",
      "--userconfig",
      "/dev/null",
      "--cache",
      join(stage, "npm-cache"),
      `${tool.package}@${tool.version}`,
    ],
    { message: "Official npm package installation failed", timeout: 180_000 },
  );
  const entry = join(packageDir, "node_modules", ".bin", name);
  const version = await inspectBinary(entry, name);
  if (version !== tool.version)
    throw new Error("Installed CLI version did not match catalog");
  return { entry, packageDir, version };
}

async function installBinary(name, tool, source, stage) {
  const archivePath = join(
    stage,
    new URL(source.url).pathname.endsWith(".zip") ? "download.zip" : "download",
  );
  await fetchToFile(source.url, archivePath);
  await checksum(source, source.url, archivePath);
  if (tool.kind === "binary") return { entry: archivePath, version: null };
  const extracted = join(stage, "extracted");
  await extractArchive(archivePath, extracted, source.archiveMember ?? null);
  const entry = await locateBinary(extracted, source.binary);
  if (!entry)
    throw new Error("Expected executable not found in official archive");
  return { entry, version: null };
}

async function installOne(name) {
  const tool = catalog.tools[name];
  if (!tool) throw new Error(`Unknown CLI: ${name}`);
  const platform = platformKey();
  if (!platform)
    throw new Error("Only Linux x64 and macOS arm64 are supported");

  const source = tool.kind === "npm" ? null : tool.platformSources?.[platform];
  if (tool.kind !== "npm" && !source)
    throw new Error(
      "No verified official release is cataloged for this platform",
    );
  await mkdir(dataDir, { recursive: true });
  const stage = join(dataDir, `.cli-install-${name}-${randomUUID()}`);
  await mkdir(stage, { recursive: true, mode: 0o700 });
  let packageTarget = null;
  let packageBackup = null;
  let linkTarget = join(binDir, name);
  let linkBackup = null;
  let committed = false;
  let linkInstalled = false;
  try {
    let entry;
    if (tool.kind === "npm") {
      const installed = await installNpm(name, tool, stage);
      packageTarget = join(dataDir, "tools", "cli", name);
      await mkdir(dirname(packageTarget), { recursive: true });
      try {
        packageBackup = `${packageTarget}.old-${randomUUID()}`;
        await rename(packageTarget, packageBackup);
      } catch (error) {
        packageBackup = null;
        if (error.code !== "ENOENT") throw error;
      }
      await rename(installed.packageDir, packageTarget);
      entry = join(packageTarget, "node_modules", ".bin", name);
    } else {
      ({ entry } = await installBinary(name, tool, source, stage));
      const stagedBinary = join(stage, name);
      await copyFile(entry, stagedBinary);
      await chmod(stagedBinary, 0o755);
      entry = stagedBinary;
    }
    await mkdir(binDir, { recursive: true });
    if (tool.kind === "npm") {
      try {
        linkBackup = `${linkTarget}.old-${randomUUID()}`;
        await rename(linkTarget, linkBackup);
      } catch (error) {
        linkBackup = null;
        if (error.code !== "ENOENT") throw error;
      }
      const linkStage = join(stage, name);
      await symlink(relative(binDir, entry), linkStage);
      const version = await inspectBinary(linkStage, name);
      if (version !== tool.version)
        throw new Error("Installed CLI version did not match catalog");
      await rename(linkStage, linkTarget);
      linkInstalled = true;
    } else {
      const version = await inspectBinary(entry, name);
      if (version !== tool.version)
        throw new Error("Installed CLI version did not match catalog");
      await rename(entry, linkTarget);
      linkInstalled = true;
    }
    committed = true;
  } finally {
    await rm(stage, { recursive: true, force: true });
    if (committed) {
      if (packageBackup)
        await rm(packageBackup, { recursive: true, force: true });
      if (linkBackup) await rm(linkBackup, { recursive: true, force: true });
    } else {
      if (linkInstalled) await rm(linkTarget, { recursive: true, force: true });
      if (linkBackup) await rename(linkBackup, linkTarget);
      if (packageTarget)
        await rm(packageTarget, { recursive: true, force: true });
      if (packageBackup) await rename(packageBackup, packageTarget);
    }
  }
  return name;
}

if (command === "--status") {
  console.log(JSON.stringify(await status(), null, 2));
} else if (command === "--install") {
  const name = value("--install");
  await installOne(name);
  console.log(
    JSON.stringify(
      (await status()).tools.find((tool) => tool.name === name),
      null,
      2,
    ),
  );
} else if (command === "--run") {
  const name = value("--run");
  const separator = args.indexOf("--");
  const runArgs = separator >= 0 ? args.slice(separator + 1) : [];
  const current = (await status()).tools.find((tool) => tool.name === name);
  if (!current) throw new Error(`Unknown CLI: ${name}`);
  if (!current.ready) {
    console.error(
      `Installing ${name} ${current.catalogVersion} into the personal data directory on first use.`,
    );
    await installOne(name);
  }
  const child = spawn(join(binDir, name), runArgs, {
    stdio: "inherit",
    windowsHide: true,
  });
  child.once("error", () => (process.exitCode = 1));
  child.once("close", (code) => (process.exitCode = code ?? 1));
} else if (command === "--install-all") {
  const result = { installed: [], failed: [] };
  for (const name of Object.keys(catalog.tools)) {
    try {
      result.installed.push(await installOne(name));
    } catch (error) {
      result.failed.push({ name, error: error.message });
    }
  }
  console.log(JSON.stringify(result, null, 2));
  if (result.failed.length) process.exitCode = 1;
} else {
  throw new Error(
    "Use --status, --install NAME, --install-all, or --run NAME -- ARGS with --data-dir DIR",
  );
}
