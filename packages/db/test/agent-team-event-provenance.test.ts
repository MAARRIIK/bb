import { afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PERSONAL_PROJECT_ID, threadScope, turnScope } from "@bb/domain";
import {
  appendStoredThreadEventInTransaction,
  appendStoredThreadEventsInTransaction,
  createThread,
  events,
  getHighWaterMarks,
  noopNotifier,
  threads,
  threadSearchSegments,
  type DbConnection,
} from "../src/index.js";
import { createMigratedConnection } from "../src/testing.js";

const opened: DbConnection[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.$client.close();
});
function setup() {
  const db = createMigratedConnection();
  opened.push(db);
  const thread = createThread(db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    providerId: "codex",
    status: "idle",
  });
  db.update(threads)
    .set({ providerSessionId: "native-session" })
    .where(eq(threads.id, thread.id))
    .run();
  return { db, thread };
}
function requested(threadId: string) {
  return {
    type: "client/team/requested" as const,
    threadId,
    scope: threadScope(),
    data: {
      intentId: "intent",
      clientMessageId: "message",
      teamId: "team",
      teamRevision: 1,
      input: [{ type: "text" as const, text: "Visible request", mentions: [] }],
    },
  };
}
function queued(threadId: string) {
  return {
    type: "system/team/status" as const,
    threadId,
    scope: threadScope(),
    data: {
      intentId: "intent",
      clientMessageId: "message",
      requestId: null,
      generation: 0,
      revision: 1,
      phase: "queued" as const,
      rootTaskId: null,
      executionId: null,
      resultId: null,
      rawStatus: null,
      verdict: null,
    },
  };
}
describe("server-owned team event provenance", () => {
  it("keeps team events neutral while ordinary events retain native provenance", () => {
    const { db, thread } = setup();
    const before = db
      .select()
      .from(threads)
      .where(eq(threads.id, thread.id))
      .get();
    const sequences = db.transaction((tx) =>
      appendStoredThreadEventsInTransaction(tx, [
        requested(thread.id),
        queued(thread.id),
        {
          type: "system/error",
          threadId: thread.id,
          scope: threadScope(),
          data: { message: "Native control" },
        },
      ]),
    );
    expect(sequences).toEqual([1, 2, 3]);
    const rows = db
      .select()
      .from(events)
      .where(eq(events.threadId, thread.id))
      .all();
    expect(
      rows.slice(0, 2).map((row) => ({
        providerId: row.providerId,
        providerSessionId: row.providerSessionId,
        providerThreadId: row.providerThreadId,
        turnId: row.turnId,
        scopeKind: row.scopeKind,
      })),
    ).toEqual(
      Array.from({ length: 2 }, () => ({
        providerId: null,
        providerSessionId: null,
        providerThreadId: null,
        turnId: null,
        scopeKind: "thread",
      })),
    );
    expect(rows[2]).toMatchObject({
      providerId: "codex",
      providerSessionId: "native-session",
      type: "system/error",
    });
    expect(
      db
        .select()
        .from(threadSearchSegments)
        .where(eq(threadSearchSegments.threadId, thread.id))
        .all(),
    ).toMatchObject([
      {
        sourceKind: "user_message",
        sourceKey: "event:1",
        text: "Visible request",
      },
    ]);
    expect(
      db.select().from(threads).where(eq(threads.id, thread.id)).get(),
    ).toEqual(before);
  });

  it.each(["native-owner", "private-input", "turn-scope"] as const)(
    "rejects %s before appending any sibling even when the caller catches the error",
    (invalid) => {
      const { db, thread } = setup();
      const valid = requested(thread.id);
      const event =
        invalid === "native-owner"
          ? { ...valid, providerThreadId: "native-thread" }
          : invalid === "private-input"
            ? {
                ...valid,
                data: { ...valid.data, executionInput: valid.data.input },
              }
            : { ...valid, scope: turnScope("fake-native-turn") };
      db.transaction((tx) => {
        expect(() =>
          appendStoredThreadEventsInTransaction(tx, [
            {
              type: "system/error",
              threadId: thread.id,
              scope: threadScope(),
              data: { message: "Must not commit a partial batch" },
            },
            event,
          ]),
        ).toThrow();
        expect(
          tx.select().from(events).where(eq(events.threadId, thread.id)).all(),
        ).toEqual([]);
      });
      expect(getHighWaterMarks(db, [thread.id])[thread.id] ?? 0).toBe(0);
    },
  );

  it("rolls a canonical team event back with its owning transaction", () => {
    const { db, thread } = setup();
    expect(() =>
      db.transaction((tx) => {
        appendStoredThreadEventInTransaction(tx, queued(thread.id));
        throw new Error("Owner admission failed");
      }),
    ).toThrow("Owner admission failed");
    expect(
      db.select().from(events).where(eq(events.threadId, thread.id)).all(),
    ).toEqual([]);
    expect(getHighWaterMarks(db, [thread.id])[thread.id] ?? 0).toBe(0);
  });
});
