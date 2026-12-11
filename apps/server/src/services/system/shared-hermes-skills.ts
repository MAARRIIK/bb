import { lstat, mkdir, readdir, readFile, symlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import matter from "gray-matter";
import { z } from "zod";

const EXCLUDED = new Set([
  ".git",
  ".github",
  ".hub",
  ".archive",
  ".curator_backups",
  ".locks",
  ".venv",
  "venv",
  "node_modules",
  "site-packages",
  "__pycache__",
  ".tox",
  ".nox",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "_org",
]);

export async function shareHermesSkills({
  dataDir,
  home = homedir(),
  env = process.env,
  platform = process.platform,
  reservedIdeSkills = new Set<string>(),
}: {
  dataDir: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  reservedIdeSkills?: ReadonlySet<string>;
}): Promise<{ linked: number; preserved: number; unsupported: number }> {
  const configuredHome = (
    value: string | undefined,
    ...fallback: string[]
  ): string => {
    const configured = value?.trim();
    if (!configured) return join(home, ...fallback);
    if (configured === "~") return home;
    return resolve(
      home,
      configured.startsWith("~/") ? configured.slice(2) : configured,
    );
  };
  const skillsDir = join(configuredHome(env.HERMES_HOME, ".hermes"), "skills");
  const configHome = configuredHome(env.XDG_CONFIG_HOME, ".config");
  const roots = new Set([
    join(dataDir, "skills"),
    join(home, ".agents", "skills"),
    join(configuredHome(env.CLAUDE_CONFIG_DIR, ".claude"), "skills"),
    join(home, ".cursor", "skills"),
    join(home, ".qwen", "skills"),
    join(home, ".gemini", "skills"),
    join(home, ".gemini", "config", "skills"),
    join(configHome, "opencode", "skills"),
    join(configuredHome(env.PI_CODING_AGENT_DIR, ".pi", "agent"), "skills"),
    join(configuredHome(env.PI_CODING_AGENT_DIR, ".omp", "agent"), "skills"),
    join(configuredHome(env.GROK_HOME, ".grok"), "skills"),
  ]);
  if (env.OPENCODE_CONFIG_DIR?.trim()) {
    roots.add(join(configuredHome(env.OPENCODE_CONFIG_DIR), "skills"));
  }
  for (const candidate of [
    join(configuredHome(env.KIMI_CODE_HOME, ".kimi"), "skills"),
    join(configHome, "agents", "skills"),
  ]) {
    const existing = await lstat(candidate).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    });
    if (existing?.isDirectory() || existing?.isSymbolicLink())
      roots.add(candidate);
  }
  const result = { linked: 0, preserved: 0, unsupported: 0 };
  const targetPlatform =
    platform === "darwin"
      ? "macos"
      : platform === "win32"
        ? "windows"
        : platform;
  async function visit(directory: string, depth: number): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true }).catch(
      (error: unknown) => {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          return [];
        throw error;
      },
    );
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (EXCLUDED.has(entry.name) || !entry.isDirectory()) continue;
      const source = join(directory, entry.name);
      const content = await readFile(join(source, "SKILL.md"), "utf8").catch(
        (error: unknown) => {
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          )
            return null;
          throw error;
        },
      );
      if (content === null) {
        if (depth === 0) await visit(source, 1);
        continue;
      }
      let parsed: unknown;
      try {
        parsed = matter(content).data;
      } catch {
        continue;
      }
      const metadata = z
        .object({
          name: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/),
          description: z.string().min(1),
          platforms: z.array(z.string()).optional(),
        })
        .safeParse(parsed);
      if (!metadata.success) continue;
      const { name, platforms } = metadata.data;
      if (platforms !== undefined && !platforms.includes(targetPlatform)) {
        result.unsupported += 1;
        continue;
      }
      for (const root of roots) {
        if (root === join(dataDir, "skills") && reservedIdeSkills.has(name)) {
          result.preserved += 1;
          continue;
        }
        await mkdir(root, { recursive: true });
        const destination = join(root, name);
        const existing = await lstat(destination).catch((error: unknown) => {
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          )
            return null;
          throw error;
        });
        if (existing !== null) {
          result.preserved += 1;
          continue;
        }
        try {
          await symlink(source, destination, "dir");
          result.linked += 1;
        } catch (error) {
          if (
            !(
              error instanceof Error &&
              "code" in error &&
              error.code === "EEXIST"
            )
          )
            throw error;
          result.preserved += 1;
        }
      }
    }
  }
  await visit(skillsDir, 0);
  return result;
}
