import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import {
  claimThreadRunDispatch,
  createConnection,
  createThread,
  getThreadRunDispatch,
  migrate,
  noopNotifier,
  readThreadRunState,
  settleThreadRunDispatch,
  threadTurnRequests,
  threadRunStates,
} from "../../src/index.js";
import { createMigratedConnection } from "../../src/testing.js";
import { dropAgentTeamTables } from "../helpers/rewind.js";

function fixture() {
  const db = createMigratedConnection();
  const thread = createThread(db, noopNotifier, {
    projectId: PERSONAL_PROJECT_ID,
    providerId: "codex",
    status: "active",
  });
  return {
    db,
    intent: {
      threadId: thread.id,
      requestId: "request",
      hostId: "host",
      executionId: "first",
    },
  };
}

it("keeps uncertainty and refuses duplicate claims across two SQLite reopens", () => {
  const { db: initial, intent } = fixture();
  const dir = mkdtempSync(join(tmpdir(), "bb-run-dispatch-"));
  const path = join(dir, "state.sqlite");
  expect(claimThreadRunDispatch(initial, intent)).toBe(true);
  writeFileSync(path, initial.$client.serialize());
  initial.$client.close();
  try {
    for (const executionId of ["restart-one", "restart-two"]) {
      const db = createConnection(path);
      const competitor = createConnection(path);
      try {
        expect(getThreadRunDispatch(db, intent)?.state).toBe("uncertain");
        expect(claimThreadRunDispatch(db, { ...intent, executionId })).toBe(
          false,
        );
        expect(
          claimThreadRunDispatch(competitor, {
            ...intent,
            executionId: "competitor",
          }),
        ).toBe(false);
      } finally {
        competitor.$client.close();
        db.$client.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("admits proven not-started work and fences late receipts from its previous execution", () => {
  const { db, intent } = fixture();
  try {
    expect(claimThreadRunDispatch(db, intent)).toBe(true);
    settleThreadRunDispatch(db, { ...intent, state: "not-started" });
    const next = { ...intent, executionId: "second" };
    expect(claimThreadRunDispatch(db, next)).toBe(true);
    settleThreadRunDispatch(db, { ...intent, state: "accepted" });
    expect(getThreadRunDispatch(db, intent)).toMatchObject({
      state: "uncertain",
      executionId: "second",
    });
    settleThreadRunDispatch(db, { ...next, state: "accepted" });
    settleThreadRunDispatch(db, { ...next, state: "not-started" });
    expect(getThreadRunDispatch(db, intent)?.state).toBe("accepted");
    expect(
      claimThreadRunDispatch(db, { ...intent, executionId: "third" }),
    ).toBe(false);
    expect(
      claimThreadRunDispatch(db, {
        ...intent,
        requestId: "explicit-new-request",
      }),
    ).toBe(true);
  } finally {
    db.$client.close();
  }
});

it("migrates existing unanswered intents conservatively without changing stop state", () => {
  const { db, intent } = fixture();
  try {
    dropAgentTeamTables(db);
    db.$client.exec(
      "DROP TABLE thread_run_dispatches; DELETE FROM __drizzle_migrations WHERE created_at >= 1796492620727",
    );
    db.insert(threadTurnRequests)
      .values({
        ...intent,
        kind: "new-turn",
        phase: "unconfirmed",
        sentAt: 123,
      })
      .run();
    db.insert(threadRunStates)
      .values({
        threadId: intent.threadId,
        stopReason: "manual-stop",
        stopRequestedAt: 124,
        stopSentAt: 125,
        updatedAt: 125,
      })
      .run();
    const before = readThreadRunState(db, intent.threadId);
    migrate(db);
    expect(readThreadRunState(db, intent.threadId)).toEqual(before);
    expect(getThreadRunDispatch(db, intent)).toMatchObject({
      state: "uncertain",
      executionId: "legacy:request",
      createdAt: 123,
    });
    expect(claimThreadRunDispatch(db, intent)).toBe(false);
  } finally {
    db.$client.close();
  }
});
