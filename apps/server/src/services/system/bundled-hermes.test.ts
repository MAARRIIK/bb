import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  stat,
} from "node:fs/promises";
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

it("records download failures before the upstream Hermes log exists", async () => {
  const f = await fixture();
  f.fetchScript.mockRejectedValueOnce(new Error("network unavailable"));
  await expect(ensureBundledHermes(f.args)).rejects.toThrow(
    "hermes-install.log",
  );
  const log = await readFile(
    join(f.args.dataDir, "logs", "hermes-install.log"),
    "utf8",
  );
  expect(log).toContain("download");
  expect(log).toContain("network unavailable");
  expect(f.runInstaller).not.toHaveBeenCalled();
});

it("persists early installer output and the failed stage", async () => {
  const f = await fixture();
  const script =
    "#!/bin/bash\nprintf 'early installation output\\n'\nprintf 'git is required\\n' >&2\nexit 23\n";
  f.fetchScript.mockResolvedValue(script);
  await expect(
    ensureBundledHermes({
      ...f.args,
      env: { PATH: "/usr/bin:/bin" },
      runInstaller: undefined,
      source: {
        ...f.args.source,
        sha256: createHash("sha256").update(script).digest("hex"),
      },
    }),
  ).rejects.toThrow("did not complete");
  const logPath = join(f.args.dataDir, "logs", "hermes-install.log");
  const log = await readFile(logPath, "utf8");
  expect(log).toContain("early installation output");
  expect(log).toContain("git is required");
  expect(log).toContain("23");
  expect((await stat(logPath)).mode & 0o777).toBe(0o600);
});

it("shares an existing manually installed Hermes skill with IDE and other CLIs", async () => {
  const f = await fixture();
  await f.runInstaller();
  const skill = join(
    f.args.home,
    ".hermes",
    "skills",
    "development",
    "portable",
  );
  await mkdir(skill, { recursive: true });
  const content =
    "---\nname: portable\ndescription: Portable skill\n---\nRead prerequisites.\n";
  await writeFile(join(skill, "SKILL.md"), content);
  expect(await ensureBundledHermes(f.args)).toBe("existing");
  for (const root of [
    join(f.args.dataDir, "skills"),
    join(f.args.home, ".agents", "skills"),
    join(f.args.home, ".claude", "skills"),
  ]) {
    expect(await readFile(join(root, "portable", "SKILL.md"), "utf8")).toBe(
      content,
    );
  }
  expect(f.fetchScript).not.toHaveBeenCalled();
});
