import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, open, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { withFileLock } from "@bb/config/file-lock";
import { shareHermesSkills } from "./shared-hermes-skills.js";
import { bundledPersonalProfileSkillNames } from "./personal-profile-assets.js";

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
  runInstaller,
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
      const logPath = join(dataDir, "logs", "hermes-install.log");
      await mkdir(join(dataDir, "logs"), { recursive: true });
      const log = await open(logPath, "a", 0o600);
      await log.chmod(0o600);
      let stage = "discovery";
      try {
        await log.appendFile(
          `\n${new Date().toISOString()} Checking Hermes installation\n`,
        );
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
          stage = "download";
          await log.appendFile("Downloading the pinned Hermes installer\n");
          const script = await fetchScript();
          if (
            createHash("sha256").update(script).digest("hex") !== source.sha256
          )
            throw new Error("Hermes installer failed SHA-256 verification");
          const installer = join(stateDir, "hermes-install.sh");
          await writeFile(installer, script, { mode: 0o600 });
          stage = "installer";
          await log.appendFile("Running the verified Hermes installer\n");
          if (runInstaller) {
            await runInstaller(installer, source.commit);
          } else {
            await new Promise<void>((resolve, reject) => {
              const child = spawn(
                "bash",
                [
                  installer,
                  "--commit",
                  source.commit,
                  "--non-interactive",
                  "--skip-browser",
                  "--skip-computer-use",
                ],
                {
                  env: { ...env, HOME: home },
                  signal,
                  timeout: 1_800_000,
                  stdio: ["ignore", log.fd, log.fd],
                },
              );
              child.once("error", reject);
              child.once("close", (code, terminationSignal) => {
                if (code === 0) resolve();
                else
                  reject(
                    new Error(
                      `Hermes installer exited with ${terminationSignal ?? code}`,
                    ),
                  );
              });
            });
          }
          stage = "launcher verification";
          binary = join(home, ".local", "bin", "hermes");
          await access(binary, constants.X_OK);
        }
        stage = "launcher publication";
        if (binary !== managedBin) {
          await mkdir(join(dataDir, "bin"), { recursive: true });
          const quoted = "'" + binary.replaceAll("'", "'\"'\"'") + "'";
          try {
            await writeFile(managedBin, `#!/bin/sh\nexec ${quoted} "$@"\n`, {
              mode: 0o700,
              flag: "wx",
            });
          } catch (error) {
            if (
              !(
                error instanceof Error &&
                "code" in error &&
                error.code === "EEXIST"
              )
            )
              throw error;
          }
        }
        stage = "skill sharing";
        const sharedSkills = await shareHermesSkills({
          dataDir,
          home,
          env,
          reservedIdeSkills: await bundledPersonalProfileSkillNames(),
        });
        await log.appendFile(
          `Shared Hermes skills: ${JSON.stringify(sharedSkills)}\n`,
        );
        await log.appendFile(
          `Hermes installation checked: ${existing ? "existing" : "installed"}\n`,
        );
        return existing ? "existing" : "installed";
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        await log.appendFile(`Failed during ${stage}: ${reason}\n`);
        throw new Error(
          `Hermes installation did not complete during ${stage}: ${reason}; see ${logPath}`,
          { cause: error },
        );
      } finally {
        await log.close();
      }
    },
  });
}
