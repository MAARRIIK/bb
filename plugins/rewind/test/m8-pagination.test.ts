import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { RewindService, type ServiceDeps } from "../src/service";
import { MIGRATIONS, RewindStore } from "../src/store";

describe("rewind current timeline pagination", () => {
  it("reads olderCursor pages, deduplicates steers and numbers the complete history", async () => {
    const db = new Database(":memory:");
    for (const migration of MIGRATIONS) db.exec(migration);
    const cursor = { anchorId: "old", anchorSeq: 20 };
    const message = (seq: number, turnId: string) => ({ kind: "conversation", role: "user", sourceSeqEnd: seq, text: "message " + seq, turnId });
    const timeline = vi.fn()
      .mockResolvedValueOnce({ rows: [message(30, "turn-b"), message(31, "turn-b")], timelinePage: { olderCursor: cursor, historySnapshot: "snapshot-a" } })
      .mockResolvedValueOnce({ rows: [message(10, "turn-a")], timelinePage: { olderCursor: null, historySnapshot: "snapshot-a" } });
    const sdk = { threads: { timeline } } as unknown as PluginBbSdk;
    const service = new RewindService({ sdk: () => sdk, store: new RewindStore(db), log: { debug: vi.fn() } } as unknown as ServiceDeps);
    try {
      expect(await service.userMessages("thr_test")).toEqual([
        { number: 1, sourceSeqEnd: 10, text: "message 10", fromUser: true },
        { number: 2, sourceSeqEnd: 30, text: "message 30", fromUser: true },
      ]);
      expect(timeline.mock.calls[1]?.[0]).toMatchObject({ threadId: "thr_test", beforeAnchorId: "old", beforeAnchorSeq: "20" });
    } finally { db.close(); }
  });
  it("keeps bounded incomplete history unnumbered", async () => {
    const db = new Database(":memory:");
    for (const migration of MIGRATIONS) db.exec(migration);
    const timeline = vi.fn().mockResolvedValue({ rows: [{ kind: "conversation", role: "user", sourceSeqEnd: 30, text: "later" }], timelinePage: { olderCursor: { anchorId: "old", anchorSeq: 20 }, historySnapshot: "snapshot-a" } });
    const service = new RewindService({ sdk: () => ({ threads: { timeline } } as unknown as PluginBbSdk), store: new RewindStore(db), log: { debug: vi.fn() } } as unknown as ServiceDeps);
    try {
      expect(await service.userMessages("thr_test")).toEqual([{ number: null, sourceSeqEnd: 30, text: "later", fromUser: true }]);
      expect(timeline).toHaveBeenCalledTimes(30);
    } finally { db.close(); }
  });
});

