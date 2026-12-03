import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { ensureBundledHermes } from "./bundled-hermes.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "bundled-hermes-"));
  roots.push(root);
  const home = join(root, "home with ' quote");
  const dataDir = join(root, "ide");
  const binary = join(home, ".local", "bin", "hermes");
  const script = "#!/bin/sh\nexit 0\n";
  const runInstaller = vi.fn(async () => {
    await mkdir(join(home, ".local", "bin"), { recursive: true });
    await writeFile(binary, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  });
  const fetchScript = vi.fn(async () => script);
  const args = {
    home,
    dataDir,
    env: { PATH: "" },
    signal: new AbortController().signal,
    fetchScript,
    runInstaller,
    source: {
      commit: "a".repeat(40),
      sha256: createHash("sha256").update(script).digest("hex"),
    },
  };
  return { args, binary, runInstaller, fetchScript };
}

it("installs a verified pinned release non-interactively and publishes the launcher once", async () => {
  const f = await fixture();
  expect(await ensureBundledHermes(f.args)).toBe("installed");
  expect(f.runInstaller).toHaveBeenCalledWith(
    expect.stringContaining("hermes-install.sh"),
    f.args.source.commit,
  );
  await expect(
    promisify(execFile)(join(f.args.dataDir, "bin", "hermes"), []),
  ).resolves.toMatchObject({ stdout: "" });
  expect(await ensureBundledHermes(f.args)).toBe("existing");
  expect(f.fetchScript).toHaveBeenCalledTimes(1);
  expect(f.runInstaller).toHaveBeenCalledTimes(1);
});

it("preserves an existing Hermes and never downloads or reinstalls it", async () => {
  const f = await fixture();
  await f.runInstaller();
  f.runInstaller.mockClear();
  expect(await ensureBundledHermes(f.args)).toBe("existing");
  expect(f.fetchScript).not.toHaveBeenCalled();
  expect(f.runInstaller).not.toHaveBeenCalled();
});

it("rejects a modified installer before executing it", async () => {
  const f = await fixture();
  f.fetchScript.mockResolvedValue("modified");
  await expect(ensureBundledHermes(f.args)).rejects.toThrow("SHA-256");
  expect(f.runInstaller).not.toHaveBeenCalled();
});

it("does not publish a launcher after a failed installation and can retry", async () => {
  const f = await fixture();
  f.runInstaller.mockRejectedValueOnce(new Error("failure"));
  await expect(ensureBundledHermes(f.args)).rejects.toThrow("did not complete");
  await expect(
    readFile(join(f.args.dataDir, "bin", "hermes")),
  ).rejects.toThrow();
  expect(await ensureBundledHermes(f.args)).toBe("installed");
});
