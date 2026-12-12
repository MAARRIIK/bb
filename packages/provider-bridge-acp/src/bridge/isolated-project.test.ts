import { mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi, afterEach } from "vitest";
import { buildAcpSessionParams } from "../session-params.js";
import {
  projectLaunchArgs,
  isIsolatedSubscription,
} from "./isolated-project.js";

afterEach(() => {
  vi.unstubAllEnvs();
});
const args = [
  "--context",
  "desktop-linux",
  "run",
  "--rm",
  "bb-agy-isolated:1.5.29-arm64",
  "acp",
];
function session(cwd: string, approved?: string, override?: string) {
  return buildAcpSessionParams({
    cwd,
    threadId: "thread",
    additionalWorkspaceWriteRoots: [],
    providerLabel: "Antigravity",
    parameterizedModelPicker: false,
    launchSpec: {
      displayName: "Antigravity",
      command: "docker",
      args,
      env: approved
        ? { BB_AGY_READONLY_PROJECT: approved, BB_AGY_PROJECT_HOST: "host-a" }
        : {},
    },
    options: {
      permissionMode: "full",
      envVars: override ? { BB_AGY_READONLY_PROJECT: override } : {},
    },
  });
}
it("only mounts a matching canonical approved directory, read-only", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "bb shared "));
  const alias = root + "-alias";
  try {
    vi.stubEnv("BB_BRIDGE_HOST_ID", undefined);
    expect(await projectLaunchArgs(session(root, root), args)).toBe(args);
    vi.stubEnv("BB_BRIDGE_HOST_ID", "host-b");
    expect(await projectLaunchArgs(session(root, root), args)).toBe(args);
    vi.stubEnv("BB_BRIDGE_HOST_ID", "host-a");
    const active = session(root, root);
    expect(isIsolatedSubscription(active.agent)).toBe(true);
    expect(await projectLaunchArgs(active, args)).toEqual([
      ...args.slice(0, -2),
      "--mount",
      "type=bind,source=" +
        root +
        ",target=/workspace,readonly,bind-recursive=disabled",
      ...args.slice(-2),
    ]);
    expect(await projectLaunchArgs(session(root, undefined, root), args)).toBe(
      args,
    );
    expect(
      await projectLaunchArgs(session(root, root + "-other", root), args),
    ).toBe(args);
    expect(await projectLaunchArgs(session(root + "/child", root), args)).toBe(
      args,
    );
    expect(
      await projectLaunchArgs(
        { ...active, agent: { ...active.agent, command: "other" } },
        args,
      ),
    ).toBe(args);
    await symlink(root, alias);
    await expect(
      projectLaunchArgs(session(alias, alias), args),
    ).rejects.toThrow();
    for (const path of [
      "/",
      "/Users/name",
      root + "/.git",
      root + "/../etc",
      root + ",readonly",
    ]) {
      await expect(
        projectLaunchArgs(session(path, path), args),
      ).rejects.toThrow();
    }
  } finally {
    await rm(alias, { force: true });
    await rm(root, { recursive: true, force: true });
  }
});
