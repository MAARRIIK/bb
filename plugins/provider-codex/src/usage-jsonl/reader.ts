import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import path from "node:path";
import {
  parseCodexLimitLine,
  selectCodexLimitSnapshot,
  type CodexLimitSnapshot,
} from "./parser.js";

export const CODEX_JSONL_BOUNDS = Object.freeze({
  maxFiles: 32,
  maxEntries: 4096,
  maxDirectories: 256,
  maxDepth: 4,
  maxFileBytes: 256 * 1024,
  maxTotalBytes: 4 * 1024 * 1024,
  maxAgeMs: 8 * 24 * 60 * 60 * 1000,
});
type Bounds = { [K in keyof typeof CODEX_JSONL_BOUNDS]: number };
type Candidate = { file: string; modifiedAt: number };
export type CodexJsonlReadOptions = {
  codexHome: string;
  accountKey: string | null;
  sourceAccountKey: string | null;
  now: number;
  limitId?: string;
  bounds?: Partial<Bounds>;
};
export type CodexJsonlReadResult = {
  snapshot: CodexLimitSnapshot | null;
  filesRead: number;
  bytesRead: number;
  entriesVisited: number;
  exhausted: boolean;
};

function readBounds(overrides: Partial<Bounds> | undefined): Bounds {
  const result = { ...CODEX_JSONL_BOUNDS, ...overrides };
  for (const key of Object.keys(result) as (keyof Bounds)[]) {
    if (
      !Number.isSafeInteger(result[key]) ||
      result[key] <= 0 ||
      result[key] > CODEX_JSONL_BOUNDS[key]
    )
      throw new Error(`Invalid Codex JSONL bound: ${key}`);
  }
  return result;
}

export async function readCodexLimitSnapshot(
  options: CodexJsonlReadOptions,
): Promise<CodexJsonlReadResult> {
  const bounds = readBounds(options.bounds);
  const result: CodexJsonlReadResult = {
    snapshot: null,
    filesRead: 0,
    bytesRead: 0,
    entriesVisited: 0,
    exhausted: false,
  };
  if (!path.isAbsolute(options.codexHome) || !Number.isSafeInteger(options.now))
    return result;
  const candidates: Candidate[] = [];
  let directories = 0;
  async function visit(directory: string, depth: number): Promise<void> {
    if (result.exhausted) return;
    if (++directories > bounds.maxDirectories) {
      result.exhausted = true;
      return;
    }
    try {
      if (
        !(await lstat(directory)).isDirectory() ||
        (await realpath(directory)) !== directory
      )
        return;
      const entries = [];
      const handle = await opendir(directory);
      for await (const entry of handle) {
        if (++result.entriesVisited > bounds.maxEntries) {
          result.exhausted = true;
          return;
        }
        entries.push(entry);
      }
      entries.sort((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
      );
      for (const entry of entries) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          if (depth < bounds.maxDepth) await visit(file, depth + 1);
          else result.exhausted = true;
        } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
          try {
            const stat = await lstat(file);
            if (stat.isFile())
              candidates.push({ file, modifiedAt: stat.mtimeMs });
          } catch {}
        }
        if (result.exhausted) return;
      }
    } catch {}
  }
  let home: string;
  try {
    home = await realpath(options.codexHome);
  } catch {
    return result;
  }
  await visit(path.join(home, "sessions"), 0);
  await visit(path.join(home, "archived_sessions"), 0);
  if (result.exhausted) return result;
  candidates.sort(
    (left, right) =>
      right.modifiedAt - left.modifiedAt ||
      (left.file < right.file ? -1 : left.file > right.file ? 1 : 0),
  );
  const snapshots: CodexLimitSnapshot[] = [];
  for (const candidate of candidates.slice(0, bounds.maxFiles)) {
    const remaining = bounds.maxTotalBytes - result.bytesRead;
    if (remaining <= 0) break;
    try {
      const file = await open(
        candidate.file,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await file.stat();
        if (
          !stat.isFile() ||
          (await realpath(candidate.file)) !== candidate.file
        )
          continue;
        result.filesRead++;
        const length = Math.min(stat.size, bounds.maxFileBytes, remaining);
        const start = stat.size - length;
        const buffer = Buffer.alloc(length);
        let bytesRead = 0;
        while (bytesRead < length) {
          const read = await file.read(
            buffer,
            bytesRead,
            length - bytesRead,
            start + bytesRead,
          );
          if (read.bytesRead === 0) break;
          bytesRead += read.bytesRead;
          result.bytesRead += read.bytesRead;
        }
        const data = buffer.subarray(0, bytesRead);
        let offset = start > 0 ? data.indexOf(10) + 1 : 0;
        if (start > 0 && offset === 0) continue;
        while (offset < data.length) {
          const end = data.indexOf(10, offset);
          if (end === -1) break;
          const line = data.subarray(offset, end).toString("utf8");
          if (line.includes('"rate_limits"')) {
            const snapshot = parseCodexLimitLine(line, {
              source: candidate.file,
              offset: start + offset,
              sourceAccountKey: options.sourceAccountKey,
              now: options.now,
            });
            if (snapshot) snapshots.push(snapshot);
          }
          offset = end + 1;
        }
      } finally {
        await file.close();
      }
    } catch {}
  }
  result.snapshot = selectCodexLimitSnapshot(snapshots, {
    accountKey: options.accountKey,
    limitId: options.limitId ?? "codex",
    now: options.now,
    maxAgeMs: bounds.maxAgeMs,
  });
  return result;
}
