import {
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { CodexAccountProfileRegistry } from "./account-profiles.js";
import {
  FrozenCodexAccount,
  prepareCodexAccountEnvironment,
} from "./bound-account.js";
import { createCodexAppServerConnection } from "./app-server-connection.js";

let root: string;
let registry: CodexAccountProfileRegistry;
const sentinel = "three-profile-private-token";
const logSchema = z.object({
  kind: z.string(),
  home: z.string().optional(),
  auth: z.object({ id: z.string(), userId: z.string() }).nullable().optional(),
});

function credentials(index: number) {
  return {
    auth_mode: "chatgpt",
    tokens: {
      account_id: "workspace-" + index,
      access_token:
        "header." +
        Buffer.from(
          JSON.stringify({
            exp: Math.floor(Date.now() / 1000) + 3600,
            "https://api.openai.com/auth": {
              chatgpt_account_id: "workspace-" + index,
              chatgpt_user_id: "user-" + index,
            },
          }),
        ).toString("base64url") +
        "." +
        sentinel +
        index,
    },
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bb-codex-profile-registry-"));
  registry = await CodexAccountProfileRegistry.open(root);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("creates three independent private homes, proves their fake native owners and preserves them after reopen", async () => {
  const profiles = await Promise.all(
    Array.from({ length: 3 }, () => registry.createProfile()),
  );
  expect(new Set(profiles.map((profile) => profile.profileId)).size).toBe(3);
  const resolved = await Promise.all(
    profiles.map((profile) => registry.resolve(profile.profileId)),
  );
  expect(new Set(resolved.map((profile) => profile.canonicalHome)).size).toBe(
    3,
  );
  expect(
    new Set(resolved.map((profile) => profile.profile.fingerprint)).size,
  ).toBe(3);
  for (const [index, profile] of resolved.entries()) {
    const authPath = join(profile.canonicalHome, "auth.json");
    const auth = JSON.stringify(credentials(index));
    await writeFile(authPath, auth);
    const scriptPath = join(root, "script-" + index + ".json");
    const logPath = join(root, "calls-" + index + ".jsonl");
    await writeFile(scriptPath, JSON.stringify({ logPath }));
    const prepared = await prepareCodexAccountEnvironment(
      { CODEX_HOME: profile.canonicalHome },
      root,
    );
    const owner = await FrozenCodexAccount.capture(prepared, null);
    const connection = createCodexAppServerConnection({
      command: process.execPath,
      args: [
        fileURLToPath(
          new URL("./fake-bound-codex-app-server.mjs", import.meta.url),
        ),
        scriptPath,
        ...owner.launchArguments,
      ],
      cwd: root,
      env: { ...prepared.env },
      recordThreadId: null,
      onNotification() {},
      onRequest(_method, _params, responder) {
        responder.error(-32601, "Unsupported fixture callback");
      },
      onExit() {},
    });
    try {
      await connection.request({
        method: "initialize",
        params: {},
        resultSchema: z.unknown(),
        timeoutMs: 2000,
      });
      await owner.install(connection, "0.174.0");
      const identity = owner.identity;
      expect(identity.account).toEqual({
        id: "workspace-" + index,
        userId: "user-" + index,
      });
      await profile.bindProvedOwner({
        accountId: identity.account.id,
        userId: identity.account.userId,
      });
      await connection.request({
        method: "model/list",
        params: {},
        resultSchema: z.unknown(),
        timeoutMs: 2000,
      });
      await owner.verify(connection, "0.174.0");
      await connection.request({
        method: "thread/start",
        params: { cwd: root },
        resultSchema: z.unknown(),
        timeoutMs: 2000,
      });
      await owner.verify(connection, "0.174.0");
      await connection.request({
        method: "thread/resume",
        params: { threadId: "provider-bound", cwd: root },
        resultSchema: z.unknown(),
        timeoutMs: 2000,
      });
    } finally {
      owner.close();
      await connection.kill();
    }
    expect(await readFile(authPath, "utf8")).toBe(auth);
    const lines = (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => logSchema.parse(JSON.parse(line)));
    expect(
      lines
        .filter((line) => line.kind === "launch")
        .every((line) => line.home === profile.canonicalHome),
    ).toBe(true);
    expect(
      lines
        .filter((line) => line.auth != null)
        .every(
          (line) =>
            line.auth?.id === "workspace-" + index &&
            line.auth?.userId === "user-" + index,
        ),
    ).toBe(true);
  }
  const metadata = await registry.list();
  expect(metadata).toHaveLength(3);
  expect(metadata.every((profile) => profile.state === "registered")).toBe(
    true,
  );
  expect(JSON.stringify(metadata)).not.toContain(root);
  expect(JSON.stringify(metadata)).not.toContain(sentinel);
  expect(JSON.stringify(metadata)).not.toContain("workspace-");
  const reopened = await CodexAccountProfileRegistry.open(root);
  for (const [index, profile] of profiles.entries()) {
    const current = await reopened.resolve(profile.profileId);
    expect(current.profile).toEqual(resolved[index]?.profile);
    await expect(
      current.bindProvedOwner({
        accountId: "workspace-" + index,
        userId: "user-" + index,
      }),
    ).resolves.toBeUndefined();
    await expect(
      current.bindProvedOwner({
        accountId: "workspace-" + index,
        userId: "other-user",
      }),
    ).rejects.toThrow("profile_owner_changed");
  }
});

it("rejects profile home substitution through a canonical alias", async () => {
  const first = await registry.createProfile();
  const second = await registry.createProfile();
  const firstResolved = await registry.resolve(first.profileId);
  const secondResolved = await registry.resolve(second.profileId);
  await rename(
    secondResolved.canonicalHome,
    secondResolved.canonicalHome + "-original",
  );
  await symlink(firstResolved.canonicalHome, secondResolved.canonicalHome);
  await expect(secondResolved.assertCurrent()).rejects.toThrow(
    "profile_changed",
  );
  await expect(registry.resolve(second.profileId)).rejects.toThrow(
    "profile_changed",
  );
  await expect(firstResolved.assertCurrent()).resolves.toBeUndefined();
});

it("tombstones a deleted identity without retargeting it or reusing its home", async () => {
  const original = await registry.createProfile();
  const selected = await registry.resolve(original.profileId);
  await selected.bindProvedOwner({ accountId: "account-a", userId: "user-a" });
  await registry.revoke(original.profileId);
  await registry.revoke(original.profileId);
  await expect(selected.assertCurrent()).rejects.toThrow("profile_revoked");
  const reopened = await CodexAccountProfileRegistry.open(root);
  await expect(reopened.resolve(original.profileId)).rejects.toThrow(
    "profile_revoked",
  );
  const replacement = await reopened.createProfile();
  expect(replacement.profileId).not.toBe(original.profileId);
  expect(
    (await reopened.resolve(replacement.profileId)).canonicalHome,
  ).not.toBe(selected.canonicalHome);
});
