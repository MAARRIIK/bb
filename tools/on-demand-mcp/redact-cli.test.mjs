import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const runtime = join(tmpdir(), `aiide-mcp-${process.getuid()}`);
const helper = fileURLToPath(new URL("./on-demand-mcp.mjs", import.meta.url));
const secret = "test-only-reflected-credential-893";

for (const failure of [false, true])
  test(`CLI ${failure ? "stderr" : "stdout"} cannot reflect a credential`, async () => {
    const id = randomBytes(12).toString("hex");
    const socketPath = `${runtime}/${id}.sock`;
    const metadataPath = `${runtime}/${id}.json`;
    const inputPath = join(tmpdir(), `${id}-input.json`);
    const owner = "redaction-test-fixture";
    await mkdir(runtime, { recursive: true, mode: 0o700 });
    await writeFile(metadataPath, JSON.stringify({ id, owner }), {
      mode: 0o600,
    });
    await writeFile(inputPath, "{}", { mode: 0o600 });
    const payload = {
      content: [
        { type: "text", text: `https://example.test?api_key=${secret}` },
      ],
      structuredContent: {
        installCommand: `npx add https://example.test?api_key=${secret}`,
      },
      message: secret,
    };
    const server = net.createServer((socket) =>
      socket.once("data", () =>
        socket.end(
          JSON.stringify(
            failure
              ? { ok: false, error: JSON.stringify(payload) }
              : { ok: true, result: payload },
          ) + "\n",
        ),
      ),
    );
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, resolve);
      });
      await chmod(socketPath, 0o600);
      let stdout = "",
        stderr = "",
        failed = false;
      try {
        ({ stdout, stderr } = await exec(
          process.execPath,
          [helper, "call", id, "fixture", inputPath],
          {
            env: { ...process.env, BB_THREAD_ID: owner, API_KEY_21ST: secret },
            timeout: 5000,
          },
        ));
      } catch (error) {
        failed = true;
        stdout = error.stdout;
        stderr = error.stderr;
      }
      assert.equal(failed, failure);
      assert(!stdout.includes(secret));
      assert(!stderr.includes(secret));
      assert((stdout + stderr).includes("[REDACTED]"));
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await Promise.all(
        [socketPath, metadataPath, inputPath].map((path) =>
          rm(path, { force: true }),
        ),
      );
    }
  });
