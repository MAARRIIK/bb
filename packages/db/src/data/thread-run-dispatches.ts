import { and, eq } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";
import { threadRunDispatches } from "../schema.js";

export function getThreadRunDispatch(
  db: DbQueryConnection,
  args: { threadId: string; requestId: string },
) {
  return (
    db
      .select()
      .from(threadRunDispatches)
      .where(
        and(
          eq(threadRunDispatches.threadId, args.threadId),
          eq(threadRunDispatches.requestId, args.requestId),
        ),
      )
      .get() ?? null
  );
}

export function claimThreadRunDispatch(
  db: DbQueryConnection,
  args: {
    threadId: string;
    requestId: string;
    executionId: string;
    hostId: string;
  },
): boolean {
  const now = Date.now();
  return (
    db
      .insert(threadRunDispatches)
      .values({
        ...args,
        state: "uncertain",
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: threadRunDispatches.requestId,
        set: {
          executionId: args.executionId,
          hostId: args.hostId,
          state: "uncertain",
          updatedAt: now,
        },
        setWhere: and(
          eq(threadRunDispatches.threadId, args.threadId),
          eq(threadRunDispatches.state, "not-started"),
        ),
      })
      .run().changes > 0
  );
}

export function settleThreadRunDispatch(
  db: DbQueryConnection,
  args: {
    threadId: string;
    requestId: string;
    executionId: string;
    state: "accepted" | "not-started";
  },
): void {
  db.update(threadRunDispatches)
    .set({ state: args.state, updatedAt: Date.now() })
    .where(
      and(
        eq(threadRunDispatches.threadId, args.threadId),
        eq(threadRunDispatches.requestId, args.requestId),
        eq(threadRunDispatches.executionId, args.executionId),
        eq(threadRunDispatches.state, "uncertain"),
      ),
    )
    .run();
}
