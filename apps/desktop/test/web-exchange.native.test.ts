import { it, expect } from "vitest";
import { mkdtemp, readFile, writeFile, rm, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { build } from "esbuild";
it.skipIf(process.platform !== "darwin")(
  "preserves a long native website reply and refuses replay after the actual private tab closes",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "mw-native-exchange-"));
    try {
      const script = join(directory, "fixture.cjs"),
        config = join(directory, "config.json");
      await build({
        entryPoints: [join(__dirname, "fixtures/web-exchange.ts")],
        outfile: script,
        bundle: true,
        platform: "node",
        format: "cjs",
        conditions: ["source"],
        external: ["electron"],
        legalComments: "none",
      });
      await writeFile(config, JSON.stringify({ directory }));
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
      if (process.env.BB_THREAD_STORAGE)
        await writeFile(
          join(process.env.BB_THREAD_STORAGE, "native-exchange-process.log"),
          log,
        );
      expect(code, log).toBe(0);
      const result = JSON.parse(
        await readFile(join(directory, "native-exchange.json"), "utf8"),
      );
      expect(result).toMatchObject({
        success: true,
        liveVendor: false,
        requests: 2,
        paragraphsAndPreformattedIndentation: true,
        thinkingExcluded: true,
        closedTabDestroyed: true,
      });
      if (process.env.BB_THREAD_STORAGE)
        await copyFile(
          join(directory, "native-exchange.json"),
          join(process.env.BB_THREAD_STORAGE, "native-exchange.json"),
        );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  60000,
);
