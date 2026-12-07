import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import {
  requirePrivateAuthSocketDirectory,
  resolveProviderProfileSignInSocketRoot,
} from "./provider-profile-sign-in-socket-root.js";

async function directory() {
  const root = await realpath(await mkdtemp("/tmp/bbsk-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error("POSIX UID fixture required");
  return { root, uid };
}
it("accepts only a canonical owned exact0700 socket directory and preserves explicit guard checks", async () => {
  const f = await directory();
  let checks = 0;
  await requirePrivateAuthSocketDirectory(f.root, f.uid, () => {
    checks++;
  });
  expect(checks).toBe(3);
  expect((await lstat(f.root)).mode & 0o7777).toBe(0o700);
});
it("denies existing wrong permissions without chmod or ownership fallback", async () => {
  const f = await directory();
  await chmod(f.root, 0o750);
  await expect(
    requirePrivateAuthSocketDirectory(f.root, f.uid, () => undefined),
  ).rejects.toThrow("Private auth socket directory is unavailable");
  expect((await lstat(f.root)).mode & 0o7777).toBe(0o750);
});
it("denies symlink, non-directory and foreign expected UID without rewriting them", async () => {
  const f = await directory();
  const link = join(f.root, "alias"),
    file = join(f.root, "plain");
  await symlink(f.root, link);
  await writeFile(file, "fixture");
  await expect(
    requirePrivateAuthSocketDirectory(link, f.uid, () => undefined),
  ).rejects.toThrow();
  await expect(
    requirePrivateAuthSocketDirectory(file, f.uid, () => undefined),
  ).rejects.toThrow();
  await expect(
    requirePrivateAuthSocketDirectory(f.root, f.uid + 1, () => undefined),
  ).rejects.toThrow();
  expect((await lstat(link)).isSymbolicLink()).toBe(true);
  expect((await lstat(file)).isFile()).toBe(true);
});
it("rejects an exhausted real UNIX-socket byte budget without shortening or insecure fallback", async () => {
  const f = await directory();
  const path = join(
    f.root,
    "private-directory-with-a-deliberately-long-canonical-socket-path",
  );
  await mkdir(path, { mode: 0o700 });
  expect(
    Buffer.byteLength(join(path, "00000000-0000-4000-8000-000000000000.sock")),
  ).toBeGreaterThanOrEqual(100);
  await expect(
    requirePrivateAuthSocketDirectory(path, f.uid, () => undefined),
  ).rejects.toThrow();
});
it("rechecks the independent live closure after filesystem await and before any production path IO", async () => {
  const f = await directory();
  let current = true;
  const pending = requirePrivateAuthSocketDirectory(f.root, f.uid, () => {
    if (!current) throw new Error("fixture closure changed");
  });
  current = false;
  await expect(pending).rejects.toThrow("fixture closure changed");
  await expect(
    resolveProviderProfileSignInSocketRoot(() => {
      throw new Error("fixture pre-aborted closure");
    }),
  ).rejects.toThrow("fixture pre-aborted closure");
});
