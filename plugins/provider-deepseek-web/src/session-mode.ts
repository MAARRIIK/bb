import { randomUUID } from "node:crypto";
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { z } from "zod";

const modeSchema = z
  .object({
    version: z.literal(1),
    threadId: z.string().min(1),
    providerThreadId: z.string().regex(/^(?:deepseek|web)_[0-9a-f-]{36}$/u),
    workspaceActions: z.boolean(),
  })
  .strict();

export function sessionModePath(
  storage: string | undefined,
  providerThreadId: string,
): string | undefined {
  if (storage === undefined) return undefined;
  if (
    !isAbsolute(storage) ||
    !modeSchema.shape.providerThreadId.safeParse(providerThreadId).success
  )
    throw new Error("DeepSeek session mode storage identity is invalid.");
  const directory = join(storage, ".deepseek-web");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("DeepSeek session mode storage must be a directory.");
  return join(directory, providerThreadId + ".json");
}

export function readSessionMode(
  path: string | undefined,
  threadId: string,
  providerThreadId: string,
): boolean | undefined {
  if (path === undefined) return undefined;
  let fd: number;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink())
      throw new Error("Invalid mode file");
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw new Error(
      "DeepSeek session mode could not be read; choose the mode explicitly after repairing storage.",
    );
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 4096)
      throw new Error("Invalid mode file");
    const buffer = Buffer.alloc(4097);
    const count = readSync(fd, buffer, 0, buffer.length, 0);
    if (count > 4096) throw new Error("Oversized mode file");
    const mode = modeSchema.parse(
      JSON.parse(buffer.subarray(0, count).toString("utf8")),
    );
    if (
      mode.threadId !== threadId ||
      mode.providerThreadId !== providerThreadId
    )
      throw new Error("Mismatched mode file");
    return mode.workspaceActions;
  } catch {
    throw new Error(
      "DeepSeek saved session mode is invalid; refusing to enable workspace actions.",
    );
  } finally {
    closeSync(fd);
  }
}

export function writeSessionMode(
  path: string | undefined,
  threadId: string,
  providerThreadId: string,
  workspaceActions: boolean,
): void {
  if (path === undefined) return;
  const mode = modeSchema.parse({
    version: 1,
    threadId,
    providerThreadId,
    workspaceActions,
  });
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, JSON.stringify(mode), { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
