import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { access, mkdir, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { withFileLock } from "@bb/config/file-lock";

const runFile = promisify(execFile);
const HERMES_SOURCE = {
  commit: "a6d60eda2aa6d0bf59189a79647ca8e35600a141",
  sha256: "8d965a522cc93defb2690c3928591fb0a2a8b85e8ed727efe385cf868a89068a",
};

export async function ensureBundledHermes({
  dataDir,
  home = homedir(),
  env = process.env,
  signal,
  fetchScript = async () => {
    const response = await fetch(
      `https://raw.githubusercontent.com/NousResearch/hermes-agent/${HERMES_SOURCE.commit}/scripts/install.sh`,
      { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) },
    );
    if (!response.ok) throw new Error("Hermes installer download failed");
    return response.text();
  },
  source = HERMES_SOURCE,
  runInstaller = async (path, commit) => {
    await runFile(
      "bash",
      [
        path,
        "--commit",
        commit,
        "--non-interactive",
        "--skip-browser",
        "--skip-computer-use",
      ],
      {
        env: { ...env, HOME: home },
        signal,
        timeout: 1_800_000,
        maxBuffer: 8 * 1024 * 1024,
      },
    );
  },
}: {
  dataDir: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
  signal: AbortSignal;
  fetchScript?: () => Promise<string>;
  source?: { commit: string; sha256: string };
  runInstaller?: (path: string, commit: string) => Promise<void>;
}): Promise<"installed" | "existing"> {
  const stateDir = join(dataDir, "personal-profile");
  await mkdir(stateDir, { recursive: true });
  return withFileLock({
    path: join(stateDir, "hermes-install.lock"),
    timeoutMs: 1_900_000,
    work: async () => {
      const managedBin = join(dataDir, "bin", "hermes");
      const candidates = [
        managedBin,
        ...(env.PATH ?? "")
          .split(delimiter)
          .filter(Boolean)
          .map((dir) => join(dir, "hermes")),
        join(home, ".local", "bin", "hermes"),
      ];
      let binary: string | undefined;
      for (const candidate of candidates) {
        try {
          await access(candidate, constants.X_OK);
          binary = candidate;
          break;
        } catch {
          continue;
        }
      }
      const existing = binary !== undefined;
      if (!binary) {
        const script = await fetchScript();
        if (createHash("sha256").update(script).digest("hex") !== source.sha256)
          throw new Error("Hermes installer failed SHA-256 verification");
        const installer = join(stateDir, "hermes-install.sh");
        await writeFile(installer, script, { mode: 0o600 });
        try {
          await runInstaller(installer, source.commit);
        } catch {
          throw new Error(
            "Hermes installation did not complete; check Hermes installation logs and restart IDE to retry",
          );
        }
        binary = join(home, ".local", "bin", "hermes");
        await access(binary, constants.X_OK);
      }
      if (binary !== managedBin) {
        await mkdir(join(dataDir, "bin"), { recursive: true });
        const quoted = "'" + binary.replaceAll("'", "'\"'\"'") + "'";
        try {
          await writeFile(managedBin, `#!/bin/sh\nexec ${quoted} "$@"\n`, {
            mode: 0o700,
            flag: "wx",
          });
        } catch (error) {
          if (!(
            error instanceof Error &&
            "code" in error &&
            error.code === "EEXIST"
          ))
            throw error;
        }
      }
      return existing ? "existing" : "installed";
    },
  });
}
