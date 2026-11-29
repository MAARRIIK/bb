import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const helper = fileURLToPath(new URL("./on-demand-mcp.mjs", import.meta.url));
const fixture = fileURLToPath(new URL("./test-server.mjs", import.meta.url));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test(
  "queued status preserves the idle timer without extending its deadline",
  { timeout: 15000 },
  async () => {
    const home = await mkdtemp(join(tmpdir(), "mcp-home-"));
    const env = {
      ...process.env,
      HOME: home,
      BB_THREAD_ID: `test-${process.pid}`,
      AI_IDE_MCP_IDLE_MS: "1000",
    };
    await mkdir(join(home, ".bb"));
    await writeFile(
      join(home, ".bb", "mcp.json"),
      JSON.stringify({
        servers: { fixture: { command: process.execPath, args: [fixture] } },
      }),
    );
    const cli = async (...args) =>
      JSON.parse(
        (await exec(process.execPath, [helper, ...args], { env })).stdout,
      );
    let id;
    try {
      ({ sessionId: id } = await cli("open", "fixture"));
      const input = join(home, "input.json");
      await writeFile(input, "{}");
      const call = spawn(
        process.execPath,
        [helper, "call", id, "wait", input],
        { env, stdio: "ignore" },
      );
      await pause(250);
      const status = cli("status", id);
      const result = await new Promise((resolve, reject) => {
        call.on("error", reject);
        call.on("exit", resolve);
      });
      assert.equal(result, 0);
      await status;
      const metadata = join(
        tmpdir(),
        `aiide-mcp-${process.getuid()}`,
        `${id}.json`,
      );
      await pause(650);
      await cli("status", id);
      await pause(650);
      await assert.rejects(readFile(metadata), { code: "ENOENT" });
      id = undefined;
    } finally {
      if (id) await cli("close", id).catch(() => {});
      await rm(home, { recursive: true, force: true });
    }
  },
);
