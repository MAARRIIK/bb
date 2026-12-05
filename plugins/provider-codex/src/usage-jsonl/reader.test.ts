import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { collectCodexJsonlFallback } from "./fallback.js";
import { readCodexLimitSnapshot } from "./reader.js";
import { ACCOUNT, event, jsonl, NOW, OBSERVED } from "./fixtures/events.js";

describe("bounded host-local Codex JSONL reader", () => {
  let home: string;
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "codex-jsonl-"));
  });
  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });
  const options = () => ({
    codexHome: home,
    accountKey: ACCOUNT,
    sourceAccountKey: null,
    now: NOW,
  });
  async function write(relative: string, content: string) {
    const file = path.join(home, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
    return file;
  }

  it("survives corrupted records and a truncated tail and visits the archive", async () => {
    await write(
      "sessions/2026/12/05/a.jsonl",
      "not json\n" + jsonl(event()) + '{"timestamp":"truncated',
    );
    await write(
      "archived_sessions/b.jsonl",
      jsonl(
        event({ observedAt: NOW - 10_000, used: 60 }),
        event({ observedAt: OBSERVED, used: 1 }),
      ),
    );
    const result = await readCodexLimitSnapshot(options());
    expect(result).toMatchObject({
      filesRead: 2,
      exhausted: false,
      snapshot: {
        observedAt: NOW - 10_000,
        windows: [{ usedPercent: 60 }, {}],
      },
    });
    expect(result.snapshot?.source).toContain("archived_sessions/b.jsonl");
  });

  it("returns absence for missing, expired, unknown and mismatched accounts", async () => {
    expect((await readCodexLimitSnapshot(options())).snapshot).toBeNull();
    await write(
      "sessions/a.jsonl",
      jsonl(event({ accountId: null }), event({ accountId: "account-b" })),
    );
    expect(await collectCodexJsonlFallback(options())).toBeNull();
    await write(
      "sessions/a.jsonl",
      jsonl({
        ...event(),
        payload: {
          type: "token_count",
          rate_limits: {
            account_id: "account-a",
            primary: {
              used_percent: 100,
              window_minutes: 300,
              resets_at: (NOW - 1000) / 1000,
            },
          },
        },
      }),
    );
    expect(await collectCodexJsonlFallback(options())).toBeNull();
  });

  it("reports a historical measurement in existing usage format without forecasting resets", async () => {
    await write("sessions/a.jsonl", jsonl(event()));
    expect(await collectCodexJsonlFallback(options())).toMatchObject({
      accountKey: ACCOUNT,
      observedAt: OBSERVED,
      usage: {
        status: "ok",
        windows: [
          {
            kind: "five-hour",
            usedPercent: 42,
            resetsAt: new Date(NOW + 300_000).toISOString(),
            label: expect.stringContaining("Last known"),
          },
          { kind: "weekly", usedPercent: 67 },
        ],
      },
    });
  });

  it("caps files, total bytes and per-file tails, discarding partial boundary records", async () => {
    for (const name of ["a", "b", "c"]) {
      const file = await write(
        `sessions/${name}.jsonl`,
        "x".repeat(2000) + "\n" + jsonl(event()) + '{"unfinished":',
      );
      await fs.utimes(file, NOW / 1000, NOW / 1000);
    }
    const result = await readCodexLimitSnapshot({
      ...options(),
      bounds: { maxFiles: 2, maxFileBytes: 800, maxTotalBytes: 1000 },
    });
    expect(result.filesRead).toBe(2);
    expect(result.bytesRead).toBe(1000);
    expect(result.snapshot?.source).toBe(
      path.join(await fs.realpath(home), "sessions/a.jsonl"),
    );
    expect(result.snapshot?.observedAt).toBe(OBSERVED);
    const cut = await readCodexLimitSnapshot({
      ...options(),
      bounds: { maxFileBytes: 8 },
    });
    expect(cut.bytesRead).toBe(24);
    expect(cut.snapshot).toBeNull();
  });

  it("fails closed when discovery exceeds its entry, directory or depth budget", async () => {
    await write("sessions/a.jsonl", jsonl(event()));
    await write("sessions/b.jsonl", jsonl(event()));
    expect(
      await readCodexLimitSnapshot({ ...options(), bounds: { maxEntries: 1 } }),
    ).toMatchObject({ exhausted: true, snapshot: null, filesRead: 0 });
    await write("sessions/1/2/3/4/a.jsonl", jsonl(event()));
    expect(
      await readCodexLimitSnapshot({ ...options(), bounds: { maxDepth: 1 } }),
    ).toMatchObject({ exhausted: true, snapshot: null, filesRead: 0 });
    expect(
      await readCodexLimitSnapshot({
        ...options(),
        bounds: { maxDirectories: 1 },
      }),
    ).toMatchObject({ exhausted: true, snapshot: null, filesRead: 0 });
    await expect(
      readCodexLimitSnapshot({ ...options(), bounds: { maxFiles: 33 } }),
    ).rejects.toThrow("Invalid");
  });

  it("does not follow session directories or files through symlinks or read adjacent auth files", async () => {
    const outside = await write("outside/secret.jsonl", jsonl(event()));
    await fs.mkdir(path.join(home, "sessions"));
    await fs.symlink(path.dirname(outside), path.join(home, "sessions/link"));
    await fs.symlink(outside, path.join(home, "sessions/link.jsonl"));
    await write("auth.json", jsonl(event()));
    const result = await readCodexLimitSnapshot(options());
    expect(result).toMatchObject({
      filesRead: 0,
      bytesRead: 0,
      snapshot: null,
    });
    await fs.rm(path.join(home, "sessions"), { recursive: true });
    await fs.symlink(path.join(home, "outside"), path.join(home, "sessions"));
    expect((await readCodexLimitSnapshot(options())).filesRead).toBe(0);
  });

  it("accepts a complete final record only after newline and resolves equal mtimes by path", async () => {
    const a = await write("sessions/a.jsonl", JSON.stringify(event()));
    expect((await readCodexLimitSnapshot(options())).snapshot).toBeNull();
    await fs.appendFile(a, "\n");
    const b = await write("sessions/b.jsonl", jsonl(event({ used: 90 })));
    await fs.utimes(a, NOW / 1000, NOW / 1000);
    await fs.utimes(b, NOW / 1000, NOW / 1000);
    expect(
      (await readCodexLimitSnapshot(options())).snapshot?.windows[0]
        ?.usedPercent,
    ).toBe(42);
  });
});
