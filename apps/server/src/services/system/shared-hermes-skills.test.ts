import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it } from "vitest";
import { shareHermesSkills } from "./shared-hermes-skills.js";
import { findSkillFiles } from "@bb/skill-index";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "shared-hermes-"));
  roots.push(root);
  const home = join(root, "home");
  const dataDir = join(root, "ide");
  const hermesHome = join(root, "custom-hermes");
  async function skill(
    path: string,
    name: string,
    platforms = "[linux, macos, windows]",
  ) {
    const dir = join(hermesHome, "skills", path);
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "SKILL.md"),
      `---\nname: ${name}\ndescription: "Uses native tools when available"\nplatforms: ${platforms}\n---\nKeep prerequisites and scripts.\n`,
    );
    await writeFile(join(dir, "helper.py"), "print('helper')\n");
  }
  return {
    home,
    dataDir,
    hermesHome,
    skill,
    args: {
      home,
      dataDir,
      env: { HERMES_HOME: hermesHome },
      platform: "linux" as const,
    },
  };
}

it("exposes supported categorized skills to IDE and every supported agent family with supporting files", async () => {
  const f = await fixture();
  await f.skill("development/review", "review");
  expect(await shareHermesSkills(f.args)).toEqual({
    linked: 11,
    preserved: 0,
    unsupported: 0,
  });
  for (const root of [
    join(f.dataDir, "skills"),
    join(f.home, ".agents", "skills"),
    join(f.home, ".claude", "skills"),
    join(f.home, ".cursor", "skills"),
    join(f.home, ".qwen", "skills"),
    join(f.home, ".gemini", "skills"),
    join(f.home, ".gemini", "config", "skills"),
    join(f.home, ".config", "opencode", "skills"),
    join(f.home, ".pi", "agent", "skills"),
    join(f.home, ".omp", "agent", "skills"),
    join(f.home, ".grok", "skills"),
  ]) {
    const files = await findSkillFiles({
      path: root,
      shape: "skill",
      boundaryPath: null,
    });
    expect(files.map((file) => file.name)).toEqual(["review"]);
    expect(await readFile(join(root, "review", "helper.py"), "utf8")).toContain(
      "helper",
    );
  }
  expect(await shareHermesSkills(f.args)).toEqual({
    linked: 0,
    preserved: 11,
    unsupported: 0,
  });
});

it("preserves user folders and broken user links with colliding names", async () => {
  const f = await fixture();
  await f.skill("review", "review");
  const dir = join(f.home, ".agents", "skills", "review");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), "user-owned");
  const root = join(f.home, ".claude", "skills");
  await mkdir(root, { recursive: true });
  await symlink(join(f.home, "absent"), join(root, "review"));
  expect(await shareHermesSkills(f.args)).toEqual({
    linked: 9,
    preserved: 2,
    unsupported: 0,
  });
  expect(await readFile(join(dir, "SKILL.md"), "utf8")).toBe("user-owned");
  expect((await lstat(join(root, "review"))).isSymbolicLink()).toBe(true);
});

it("reserves packaged IDE skills while sharing Hermes skills with other agents", async () => {
  const f = await fixture();
  await f.skill("review", "review");
  expect(
    await shareHermesSkills({
      ...f.args,
      reservedIdeSkills: new Set(["review"]),
    }),
  ).toEqual({ linked: 10, preserved: 1, unsupported: 0 });
  await expect(
    lstat(join(f.dataDir, "skills", "review")),
  ).rejects.toHaveProperty("code", "ENOENT");
  expect(
    (await lstat(join(f.home, ".agents", "skills", "review"))).isSymbolicLink(),
  ).toBe(true);
});

it("excludes unsupported platforms, archived and organization skills and unsafe names", async () => {
  const f = await fixture();
  await f.skill("apple/notes", "notes", "[macos]");
  await f.skill(".archive/old", "old");
  await f.skill("category/_org", "private");
  await f.skill("bad", "../../escape");
  expect(await shareHermesSkills(f.args)).toEqual({
    linked: 0,
    preserved: 0,
    unsupported: 1,
  });
});

it("honors configured agent homes and Kimi's existing priority roots", async () => {
  const f = await fixture();
  await f.skill("development/review", "review");
  const configHome = join(f.home, "settings");
  const kimiRoot = join(f.home, "custom-kimi", "skills");
  const genericRoot = join(configHome, "agents", "skills");
  await mkdir(kimiRoot, { recursive: true });
  await mkdir(genericRoot, { recursive: true });
  const env = {
    ...f.args.env,
    XDG_CONFIG_HOME: "~/settings",
    CLAUDE_CONFIG_DIR: "~/custom-claude",
    PI_CODING_AGENT_DIR: "~/custom-pi",
    OPENCODE_CONFIG_DIR: "~/custom-opencode",
    KIMI_CODE_HOME: "~/custom-kimi",
    GROK_HOME: "~/custom-grok",
  };
  await shareHermesSkills({ ...f.args, env });
  for (const root of [
    kimiRoot,
    genericRoot,
    join(configHome, "opencode", "skills"),
    ...["custom-claude", "custom-pi", "custom-opencode", "custom-grok"].map(
      (dir) => join(f.home, dir, "skills"),
    ),
  ]) {
    expect(await readFile(join(root, "review", "SKILL.md"), "utf8")).toContain(
      "Uses native tools",
    );
  }
});
