import { lstat, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";

class PrivateAuthSocketDirectoryError extends Error {
  constructor() {
    super("Private auth socket directory is unavailable");
    this.name = "PrivateAuthSocketDirectoryError";
  }
}
function requireSocketPathBudget(path: string): void {
  if (
    Buffer.byteLength(
      join(path, "00000000-0000-4000-8000-000000000000.sock"),
    ) >= 100
  )
    throw new PrivateAuthSocketDirectoryError();
}
export async function requirePrivateAuthSocketDirectory(
  canonicalPath: string,
  expectedUid: number,
  guard: () => void,
): Promise<void> {
  guard();
  requireSocketPathBudget(canonicalPath);
  let stat;
  try {
    stat = await lstat(canonicalPath);
  } catch {
    throw new PrivateAuthSocketDirectoryError();
  }
  guard();
  if (
    !Number.isSafeInteger(expectedUid) ||
    expectedUid < 0 ||
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.uid !== expectedUid ||
    (stat.mode & 0o7777) !== 0o700
  )
    throw new PrivateAuthSocketDirectoryError();
  let resolved;
  try {
    resolved = await realpath(canonicalPath);
  } catch {
    throw new PrivateAuthSocketDirectoryError();
  }
  guard();
  if (resolved !== canonicalPath) throw new PrivateAuthSocketDirectoryError();
}
export async function resolveProviderProfileSignInSocketRoot(
  guard: () => void,
): Promise<string> {
  guard();
  if (process.platform === "win32" || process.getuid === undefined)
    throw new PrivateAuthSocketDirectoryError();
  const uid = process.getuid();
  if (!Number.isSafeInteger(uid) || uid < 0)
    throw new PrivateAuthSocketDirectoryError();
  let temporaryRoot;
  try {
    temporaryRoot = await realpath("/tmp");
  } catch {
    throw new PrivateAuthSocketDirectoryError();
  }
  guard();
  const root = join(temporaryRoot, `bb-auth-keeper-${uid}`);
  requireSocketPathBudget(root);
  try {
    await mkdir(root, { mode: 0o700 });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST"))
      throw new PrivateAuthSocketDirectoryError();
  }
  guard();
  await requirePrivateAuthSocketDirectory(root, uid, guard);
  guard();
  return root;
}
