import { homedir } from "node:os";
import { join } from "node:path";
import { lstat, readdir } from "node:fs/promises";
import type { AvailableModel } from "@get-bb/plugin-sdk/provider-bridge";

const optionId = "claudeLocalProfile";
function valid(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name !== "default" &&
    /^[a-z][a-z0-9_-]{0,31}$/.test(name)
  );
}

async function directory(path: string) {
  const info = await lstat(path);
  if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid()))
    throw Error("Claude Code profile directory is not available");
}
export async function withLocalProfiles(
  catalog: { models: AvailableModel[]; selectedOnlyModels: AvailableModel[] },
  home = homedir(),
) {
  const root = join(home, ".claude-ide-profiles");
  try {
    await directory(root);
    const names = (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && valid(e.name))
      .map((e) => e.name)
      .sort()
      .slice(0, 999);
    if (!names.length) return catalog;
    const option = {
      id: optionId,
      label: "Claude Code · CLI",
      type: "select" as const,
      value: "default",
      values: [
        { id: "default", label: "Default" },
        ...names.map((id) => ({ id, label: id })),
      ],
    };
    const add = (m: AvailableModel) => ({
      ...m,
      sessionOptions: [...(m.sessionOptions ?? []), option],
    });
    return {
      ...catalog,
      models: catalog.models.map(add),
      selectedOnlyModels: catalog.selectedOnlyModels.map(add),
    };
  } catch {
    return catalog;
  }
}

export async function localProfileOptions<
  T extends {
    sessionOptions?: Record<string, string | boolean> | undefined;
    envVars?: Record<string, string> | undefined;
    accountBinding?: unknown;
  },
>(options: T, home = homedir(), inherited = process.env): Promise<T> {
  const name = options.sessionOptions?.[optionId];
  if (name === undefined || name === "default") return options;
  if (!valid(name) || options.accountBinding != null)
    throw Error("Invalid Claude Code profile selection");
  const root = join(home, ".claude-ide-profiles");
  const path = join(root, name);
  await directory(root);
  await directory(path);
  for (const env of [inherited, options.envVars ?? {}]) {
    if (
      Object.keys(env).some(
        (k) =>
          env[k] &&
          /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL)|CLAUDE_CODE_(OAUTH_TOKEN|USE_BEDROCK|USE_VERTEX|USE_FOUNDRY)|CLAUDE_CONFIG_DIR)$/i.test(
            k,
          ),
      )
    )
      throw Error(
        "Claude Code profile conflicts with an existing environment override",
      );
  }
  return {
    ...options,
    envVars: { ...options.envVars, CLAUDE_CONFIG_DIR: path },
  };
}
