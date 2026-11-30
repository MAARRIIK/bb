import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    assert.equal(status.tools.length, 7);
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
