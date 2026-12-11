import { it, expect } from "vitest";
import { createServer } from "node:http";
import { mkdtemp, writeFile, readFile, rm, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { build } from "esbuild";
it.skipIf(process.platform !== "darwin")(
  "isolates native A/B cookies and responses across full restart, logout, cancellation and expiry",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "mw-native-profiles-"));
    const server = createServer((request, response) => {
      if (request.url === "/whoami") {
        response.end(
          /(?:^|; )account=([^;]+)/.exec(request.headers.cookie ?? "")?.[1] ??
            "signed-out",
        );
        return;
      }
      response.setHeader("Content-Type", "text/html");
      response.end(
        '<!doctype html><title>Controlled WEB login</title><body><input type="password" autocomplete="current-password"><p>Manual test page</p></body>',
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const reports: string[] = [];
    try {
      const address = server.address();
      if (!address || typeof address === "string")
        throw Error("Missing address");
      const a = {
        profileId: "11111111-1111-4111-8111-111111111111",
        storageGeneration: "11111111-1111-4111-8111-111111111112",
        sessionGeneration: 1,
        sessionId: "11111111-1111-4111-8111-111111111113",
      };
      const b = {
        profileId: "22222222-2222-4222-8222-222222222221",
        storageGeneration: "22222222-2222-4222-8222-222222222222",
        sessionGeneration: 1,
        sessionId: "22222222-2222-4222-8222-222222222223",
      };
      const script = join(directory, "fixture.cjs");
      await build({
        entryPoints: [join(__dirname, "fixtures/web-profile-isolation.ts")],
        outfile: script,
        bundle: true,
        platform: "node",
        format: "cjs",
        conditions: ["source"],
        external: ["electron"],
        legalComments: "none",
      });
      for (const phase of [1, 2]) {
        const config = join(directory, "config.json");
        await writeFile(
          config,
          JSON.stringify({
            directory,
            url: "http://127.0.0.1:" + address.port + "/",
            phase,
            a,
            b,
          }),
        );
        const env = { ...process.env };
        delete env.ELECTRON_RUN_AS_NODE;
        const child = spawn(
          createRequire(__filename)("electron"),
          [script, config],
          { env, stdio: ["ignore", "pipe", "pipe"], timeout: 30000 },
        );
        let log = "";
        child.stdout.on("data", (x) => (log += x));
        child.stderr.on("data", (x) => (log += x));
        const code = await new Promise((resolve, reject) => {
          child.once("error", reject);
          child.once("exit", resolve);
        });
        reports.push(log);
        expect(code, log).toBe(0);
        expect(
          JSON.parse(
            await readFile(join(directory, "phase" + phase + ".json"), "utf8"),
          ).success,
        ).toBe(true);
      }
      if (process.env.BB_THREAD_STORAGE) {
        await writeFile(
          join(process.env.BB_THREAD_STORAGE, "mw-native-process.log"),
          reports.join("\n"),
        );
        await copyFile(
          join(directory, "phase1.json"),
          join(process.env.BB_THREAD_STORAGE, "mw-native-phase1.json"),
        );
        await copyFile(
          join(directory, "phase2.json"),
          join(process.env.BB_THREAD_STORAGE, "mw-native-phase2.json"),
        );
      }
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await rm(directory, { recursive: true, force: true });
    }
  },
  90000,
);
