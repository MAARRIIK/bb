import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { installPersonalProfileAssets } from "./personal-profile-assets.js";

const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "personal-assets-"));
  roots.push(root);
  const resourcesRoot = join(root, "resources");
  const dataDir = join(root, "data");
  await mkdir(join(resourcesRoot, "skills", "demo"), { recursive: true });
  await mkdir(join(resourcesRoot, "on-demand-mcp"), { recursive: true });
  await writeFile(join(resourcesRoot, "skills", "demo", "SKILL.md"), "first");
  await writeFile(
    join(resourcesRoot, "on-demand-mcp", "on-demand-mcp.mjs"),
    "helper",
  );
  await writeFile(
    join(resourcesRoot, "mcp.json"),
    JSON.stringify({ servers: { sample: { command: "test", enabled: true } } }),
  );
  return { root, resourcesRoot, dataDir };
}
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("personal profile assets", () => {
  it("installs disabled MCP entries, updates owned files, and preserves edits", async () => {
    const options = await fixture();
    const catalog = { schemaVersion: 1, counts: { allEntries: 259 } };
    await writeFile(
      join(options.resourcesRoot, "skill-catalog.json"),
      JSON.stringify(catalog),
    );
    await installPersonalProfileAssets(options);
    expect(
      JSON.parse(await readFile(join(options.dataDir, "mcp.json"), "utf8"))
        .servers.sample.enabled,
    ).toBe(false);
    await writeFile(
      join(options.resourcesRoot, "skills", "demo", "script.sh"),
      "exit 0",
      { mode: 0o755 },
    );
    await installPersonalProfileAssets(options);
    expect(
      (await stat(join(options.dataDir, "skills", "demo", "script.sh"))).mode &
        0o100,
    ).toBe(0o100);
    expect(
      JSON.parse(
        await readFile(
          join(options.dataDir, "personal-profile", "skill-catalog.json"),
          "utf8",
        ),
      ),
    ).toEqual(catalog);
    const skill = join(options.dataDir, "skills", "demo", "SKILL.md");
    await writeFile(
      join(options.resourcesRoot, "skills", "demo", "SKILL.md"),
      "second",
    );
    await installPersonalProfileAssets(options);
    expect(await readFile(skill, "utf8")).toBe("second");
    await writeFile(skill, "my edits");
    await writeFile(
      join(options.resourcesRoot, "skills", "demo", "SKILL.md"),
      "third",
    );
    const result = await installPersonalProfileAssets(options);
    expect(result.preserved).toContain(skill);
    expect(await readFile(skill, "utf8")).toBe("my edits");
  });
  it("preserves existing registry credentials and adds only missing disabled servers", async () => {
    const options = await fixture();
    await mkdir(options.dataDir, { recursive: true });
    await writeFile(
      join(options.dataDir, "mcp.json"),
      JSON.stringify({
        vars: { SECRET: "original" },
        servers: { existing: { enabled: true, env: { TOKEN: "secret" } } },
      }),
    );
    await installPersonalProfileAssets(options);
    const registry = JSON.parse(
      await readFile(join(options.dataDir, "mcp.json"), "utf8"),
    );
    expect(registry.vars.SECRET).toBe("original");
    expect(registry.servers.existing).toEqual({
      enabled: true,
      env: { TOKEN: "secret" },
    });
    expect(registry.servers.sample.enabled).toBe(false);
  });
  it("bootstraps only the selected CLI and quotes paths and arguments", async () => {
    const options = await fixture();
    options.dataDir = join(options.root, "data with 'quote");
    await writeFile(
      join(options.resourcesRoot, "cli-catalog.json"),
      JSON.stringify({ tools: { demo: { version: "1.0" } } }),
    );
    await writeFile(
      join(options.resourcesRoot, "tools.mjs"),
      [
        'import {writeFile,rename} from "node:fs/promises";',
        'import {join} from "node:path";',
        'const args=process.argv.slice(2);const dir=args[args.indexOf("--data-dir")+1];',
        'const target=join(dir,"bin","demo");',
        'await writeFile(target+".new", "#!/bin/sh\\nprintf \'%s\\\\n\' \\"$@\\"\\n", {mode:0o700});',
        'await rename(target+".new",target);',
      ].join("\n"),
    );
    await installPersonalProfileAssets(options);
    const binary = join(options.dataDir, "bin", "demo");
    const exec = promisify(execFile);
    await expect(
      exec(binary, ["--version"], {
        env: { ...process.env, AI_IDE_PROFILE_INSPECT: "1" },
      }),
    ).rejects.toHaveProperty("code", 127);
    const result = await exec(binary, ["two words", "$literal"]);
    expect(result.stdout.trim().split("\n")).toEqual(["two words", "$literal"]);
    const subsequent = await installPersonalProfileAssets(options);
    expect(subsequent.preserved).toContain(binary);
  });
  it("rejects symlinks escaping the skills directory", async () => {
    const options = await fixture();
    await mkdir(options.dataDir, { recursive: true });
    await symlink(options.root, join(options.dataDir, "skills"));
    await expect(installPersonalProfileAssets(options)).rejects.toThrow(
      "Symlink",
    );
  });
  it("preserves user skill directory links without reading or writing their target", async () => {
    const options = await fixture();
    const target = join(options.root, "external");
    await mkdir(target);
    await writeFile(join(target, "SKILL.md"), "user-owned");
    await mkdir(join(options.dataDir, "skills"), { recursive: true });
    const link = join(options.dataDir, "skills", "demo");
    await symlink(target, link);
    const result = await installPersonalProfileAssets(options);
    expect(result.preserved).toContain(join(link, "SKILL.md"));
    expect(await readFile(join(target, "SKILL.md"), "utf8")).toBe("user-owned");
    expect(result.installed).not.toContain(join(link, "SKILL.md"));
    expect(
      await readFile(
        join(options.dataDir, "tools", "on-demand-mcp", "on-demand-mcp.mjs"),
        "utf8",
      ),
    ).toBe("helper");
  });
});
