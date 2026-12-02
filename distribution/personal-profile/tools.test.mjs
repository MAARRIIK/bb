import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./tools.mjs", import.meta.url));

test("status reports bundled readiness separately from PATH availability", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "bb-cli-status-"));
  try {
    const result = spawnSync(
      process.execPath,
      [script, "--data-dir", dataDir, "--status"],
      {
        encoding: "utf8",
        timeout: 30_000,
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const status = JSON.parse(result.stdout);
    assert.equal(status.tools.length, 9);
    for (const tool of status.tools) {
      assert.equal(
        tool.ready,
        false,
        `${tool.name} must not be ready from host PATH alone`,
      );
      assert.equal(tool.auth, "not_checked");
    }
    const docker = status.tools.find((tool) => tool.name === "docker");
    assert.equal(docker.installSupported, true);
    assert.ok(docker.capabilities.includes("daemon_not_installed_or_started"));
    assert.equal(
      status.mcpServers.find((server) => server.name === "docker-mcp").ready,
      false,
    );
    assert.equal(status.prerequisites.node.minimum, "20.12.0");
    assert.equal(
      status.mcpServers.find((server) => server.name === "terraform-mcp-server")
        .ready,
      false,
    );
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("install rejects an unknown CLI without changing the profile", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "bb-cli-install-"));
  try {
    const result = spawnSync(
      process.execPath,
      [script, "--install", "made-up-cli", "--data-dir", dataDir],
      {
        encoding: "utf8",
        timeout: 30_000,
      },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Unknown CLI: made-up-cli/);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipFile(filename, contents) {
  const name = Buffer.from(filename);
  const data = Buffer.from(contents);
  const checksum = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE((3 << 8) | 20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE((0o100755 * 65536) >>> 0, 38);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}

test("Terraform ZIP installs through unzip even when tar rejects ZIP files", async (context) => {
  const catalog = JSON.parse(
    await readFile(new URL("./cli-catalog.json", import.meta.url), "utf8"),
  );
  const platform =
    process.platform === "linux" && process.arch === "x64"
      ? "linux-x64"
      : process.platform === "darwin" && process.arch === "arm64"
        ? "darwin-arm64"
        : null;
  if (!platform)
    return context.skip("No Terraform fixture source for this platform");

  const root = await mkdtemp(join(tmpdir(), "bb-terraform-zip-"));
  const dataDir = join(root, "data");
  const fakeBin = join(root, "fake-bin");
  const archiveName = new URL(
    catalog.tools.terraform.platformSources[platform].url,
  ).pathname
    .split("/")
    .at(-1);
  const zipPath = join(root, archiveName);
  const terraformScript = "#!/bin/sh\nprintf 'Terraform v1.5.7\\n'\n";
  const zip = zipFile("terraform", terraformScript);
  const checksum = createHash("sha256").update(zip).digest("hex");
  await writeFile(zipPath, zip);
  const mockFetch = [
    'import { readFile } from "node:fs/promises";',
    'import { Readable } from "node:stream";',
    "globalThis.fetch = async (input) => {",
    "  const url = String(input);",
    '  if (url.endsWith("_SHA256SUMS")) {',
    "    return { ok: true, url, text: async () => `${process.env.TERRAFORM_SHA256}  ${process.env.TERRAFORM_FILENAME}\\n` };",
    "  }",
    '  if (url.endsWith(".zip")) {',
    "    const contents = await readFile(process.env.TERRAFORM_FIXTURE);",
    "    return { ok: true, url, body: Readable.toWeb(Readable.from([contents])) };",
    "  }",
    '  throw new Error("Unexpected mocked download URL");',
    "};",
  ].join("\n");
  await writeFile(join(root, "mock-fetch.mjs"), mockFetch);
  await mkdir(fakeBin, { recursive: true });
  await writeFile(
    join(fakeBin, "tar"),
    '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$TAR_LOG"\nexit 42\n',
  );
  await chmod(join(fakeBin, "tar"), 0o755);
  try {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        join(root, "mock-fetch.mjs"),
        script,
        "--install",
        "terraform",
        "--data-dir",
        dataDir,
      ],
      {
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          PATH: `${fakeBin}${delimiter}${process.env.PATH ?? ""}`,
          TAR_LOG: join(root, "tar.log"),
          TERRAFORM_FILENAME: archiveName,
          TERRAFORM_FIXTURE: zipPath,
          TERRAFORM_SHA256: checksum,
          TMPDIR: root,
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const installed = JSON.parse(result.stdout);
    assert.equal(installed.installedVersion, "1.5.7");
    assert.equal(installed.ready, true);
    await assert.doesNotReject(lstat(join(dataDir, "bin", "terraform")));
    await assert.rejects(lstat(join(root, "tar.log")), { code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
