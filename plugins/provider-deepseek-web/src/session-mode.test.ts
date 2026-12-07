import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  readSessionMode,
  sessionModePath,
  writeSessionMode,
} from "./session-mode.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
function fixture() {
  const storage = mkdtempSync(join(tmpdir(), "deepseek-mode-store-"));
  directories.push(storage);
  const threadId = "thr_" + randomUUID();
  const providerThreadId = "deepseek_" + randomUUID();
  const path = sessionModePath(storage, providerThreadId);
  if (path === undefined) throw new Error("Missing mode path");
  return { storage, path, threadId, providerThreadId };
}

it("keeps unavailable host storage explicit instead of falling back to the workspace", () => {
  expect(
    sessionModePath(undefined, "deepseek_" + randomUUID()),
  ).toBeUndefined();
  expect(readSessionMode(undefined, "thread", "provider")).toBeUndefined();
  expect(() =>
    sessionModePath("relative", "deepseek_" + randomUUID()),
  ).toThrow();
  expect(() => sessionModePath("/tmp", "deepseek_../../outside")).toThrow();
});

it("persists both explicit choices for only the exact thread and provider identity", () => {
  const f = fixture();
  expect(
    readSessionMode(f.path, f.threadId, f.providerThreadId),
  ).toBeUndefined();
  for (const enabled of [false, true]) {
    writeSessionMode(f.path, f.threadId, f.providerThreadId, enabled);
    expect(readSessionMode(f.path, f.threadId, f.providerThreadId)).toBe(
      enabled,
    );
  }
  expect(() =>
    readSessionMode(f.path, "another-thread", f.providerThreadId),
  ).toThrow(/invalid/);
  expect(() =>
    readSessionMode(f.path, f.threadId, "deepseek_" + randomUUID()),
  ).toThrow(/invalid/);
  if (process.platform !== "win32")
    expect(statSync(f.path).mode & 0o777).toBe(0o600);
});

it.each(["corrupt", "oversized", "directory", "symlink"] as const)(
  "refuses %s saved state instead of enabling actions",
  (kind) => {
    const f = fixture();
    if (kind === "corrupt") writeFileSync(f.path, '{"workspaceActions":true}');
    if (kind === "oversized") writeFileSync(f.path, " ".repeat(4097));
    if (kind === "directory") mkdirSync(f.path);
    if (kind === "symlink") {
      const target = join(f.storage, "foreign.json");
      writeFileSync(
        target,
        JSON.stringify({
          version: 1,
          threadId: f.threadId,
          providerThreadId: f.providerThreadId,
          workspaceActions: true,
        }),
      );
      symlinkSync(target, f.path);
    }
    expect(() =>
      readSessionMode(f.path, f.threadId, f.providerThreadId),
    ).toThrow();
  },
);

it("does not follow a symlink when atomically replacing saved state", () => {
  const f = fixture();
  const target = join(f.storage, "foreign.txt");
  writeFileSync(target, "untouched");
  symlinkSync(target, f.path);
  writeSessionMode(f.path, f.threadId, f.providerThreadId, false);
  expect(readFileSync(target, "utf8")).toBe("untouched");
  expect(readSessionMode(f.path, f.threadId, f.providerThreadId)).toBe(false);
});
