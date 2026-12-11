import { it, expect } from "vitest";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { localProfileOptions, withLocalProfiles } from "./local-profiles.js";
import type { AvailableModel } from "@get-bb/plugin-sdk/provider-bridge";

it("keeps two local profiles isolated across concurrent starts and repeated turns", async () => {
  const home = await mkdtemp(join(tmpdir(), "claude-local-"));
  try {
    const root = join(home, ".claude-ide-profiles");
    const catalog = {
      models: [{ model: "model" } as AvailableModel],
      selectedOnlyModels: [],
    };
    expect(await withLocalProfiles(catalog, home)).toBe(catalog);
    for (const id of ["work", "personal"])
      await mkdir(join(root, id), { recursive: true });
    await symlink(join(root, "work"), join(root, "alias"), "dir");
    const result = await withLocalProfiles(catalog, home);
    const option = result.models[0]?.sessionOptions?.[0];
    expect(
      option?.type === "select" && option.values.map((item) => item.id),
    ).toEqual(["default", "personal", "work"]);
    const run = (name: string) =>
      localProfileOptions(
        {
          envVars: {} as Record<string, string>,
          sessionOptions: { claudeLocalProfile: name },
        },
        home,
        {},
      );
    const concurrent = await Promise.all(
      ["personal", "work", "personal"].map(run),
    );
    expect(concurrent.map((v) => v.envVars.CLAUDE_CONFIG_DIR)).toEqual(
      ["personal", "work", "personal"].map((name) => join(root, name)),
    );
    expect((await run("default")).envVars).toEqual({});
    for (const bad of ["alias", "../work", "missing"])
      await expect(run(bad)).rejects.toThrow();
    await expect(
      localProfileOptions(
        { sessionOptions: { claudeLocalProfile: "work" } },
        home,
        { CLAUDE_CONFIG_DIR: "another" },
      ),
    ).rejects.toThrow();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
