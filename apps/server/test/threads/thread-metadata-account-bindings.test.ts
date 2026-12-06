import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  bindThreadProviderAccountInTransaction,
  captureProviderAccountBindingInTransaction,
  environments,
  getEnvironment,
  getProviderAccountBindingSnapshot,
  getThread,
  providerAccountBindings,
  requestProviderAccountProfileRevocationInTransaction,
  threads,
} from "@bb/db";
import type { ProviderCurrentAccountIdentity } from "@bb/domain";
import {
  dispatchArchivedThreadProviderArchiveCommand,
  dispatchThreadRenameCommand,
  dispatchThreadUnarchiveCommand,
} from "../../src/services/threads/thread-commands.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import {
  seedHostSession,
  seedThreadFixture,
  seedThreadIdentity,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const operations = ["rename", "archive", "unarchive"] as const;
type Operation = (typeof operations)[number];
const profileId = "profile_12345678-1234-4123-8123-123456789abc";
const identity: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "registered", profileId, fingerprint: "a".repeat(64) },
  account: { id: "metadata-workspace", userId: "metadata-user" },
};

function fixture(harness: TestAppHarness, bound = true) {
  const data = seedThreadFixture(harness, {
    environment: { path: "/tmp/scoped-thread-metadata", status: "ready" },
    thread: { providerId: "codex", status: "idle" },
  });
  const snapshot = bound
    ? harness.db.transaction((tx) => {
        const { binding } = captureProviderAccountBindingInTransaction(tx, {
          hostId: data.host.id,
          providerId: "codex",
          identity,
        });
        const frozen = getProviderAccountBindingSnapshot(tx, binding.id, {
          hostId: data.host.id,
          providerId: "codex",
        });
        bindThreadProviderAccountInTransaction(tx, {
          threadId: data.thread.id,
          snapshot: frozen,
        });
        return frozen;
      })
    : null;
  seedThreadIdentity(harness.deps, {
    threadId: data.thread.id,
    environmentId: data.environment.id,
    providerThreadId: "metadata-native-session",
  });
  const rpc = registerHostRpcResponder(harness, {
    hostId: data.host.id,
    sessionId: data.session.id,
    onMachineEnvironment: () => {},
    handle: ({ command }) => {
      if (
        command.type === "thread.rename" ||
        command.type === "thread.archive" ||
        command.type === "thread.unarchive"
      )
        return { ok: true, result: {} };
      throw new Error("Unexpected metadata test command " + command.type);
    },
  });
  return { ...data, snapshot, rpc };
}
type Fixture = ReturnType<typeof fixture>;

function dispatch(
  harness: TestAppHarness,
  data: Fixture,
  operation: Operation,
) {
  harness.db
    .update(threads)
    .set({ archivedAt: operation === "archive" ? Date.now() : null })
    .where(eq(threads.id, data.thread.id))
    .run();
  const thread = getThread(harness.db, data.thread.id)!;
  const environment = getEnvironment(harness.db, thread.environmentId!)!;
  if (operation === "rename")
    return dispatchThreadRenameCommand(harness.deps, {
      environment,
      providerId: thread.providerId,
      threadId: thread.id,
      title: "Scoped title",
    });
  if (operation === "archive")
    return dispatchArchivedThreadProviderArchiveCommand(harness.deps, {
      threadId: thread.id,
    });
  return dispatchThreadUnarchiveCommand(harness.deps, {
    environment,
    thread,
    providerThreadId: "metadata-native-session",
  });
}

async function flush() {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("provider metadata commands retain the thread account binding", () => {
  it.each(operations)(
    "sends %s with the immutable registered account and actual workspace path",
    async (operation) => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness);
        try {
          dispatch(harness, data, operation);
          await expect.poll(() => data.rpc.requests.length).toBe(1);
          const command = data.rpc.requests[0]!.command;
          expect(command).toMatchObject({
            type: "thread." + operation,
            threadId: data.thread.id,
            environmentId: data.environment.id,
            source: { providerId: "codex", providerSessionId: null },
            accountBinding: data.snapshot,
            cwd: data.environment.path,
          });
          expect(
            harness.db.select().from(providerAccountBindings).all(),
          ).toHaveLength(1);
        } finally {
          data.rpc.unregister();
        }
      });
    },
  );

  it.each(operations)(
    "preserves the unbound legacy %s command shape",
    async (operation) => {
      await withTestHarness(async (harness) => {
        const data = fixture(harness, false);
        try {
          dispatch(harness, data, operation);
          await expect.poll(() => data.rpc.requests.length).toBe(1);
          const command = data.rpc.requests[0]!.command;
          expect(command.type).toBe("thread." + operation);
          expect(command).not.toHaveProperty("accountBinding");
          expect(command).not.toHaveProperty("cwd");
        } finally {
          data.rpc.unregister();
        }
      });
    },
  );

  describe.each([
    "revoked",
    "missing",
    "revision",
    "binding-host",
    "provider",
    "environment-host",
  ] as const)("%s account scope", (failure) => {
    it.each(operations)(
      "does not send %s through another or ambient account",
      async (operation) => {
        await withTestHarness(async (harness) => {
          const data = fixture(harness);
          let otherRpc: ReturnType<typeof registerHostRpcResponder> | undefined;
          try {
            const snapshot = data.snapshot!;
            if (failure === "revoked")
              harness.db.transaction((tx) =>
                requestProviderAccountProfileRevocationInTransaction(tx, {
                  hostId: data.host.id,
                  providerId: "codex",
                  profileId,
                  now: Date.now(),
                }),
              );
            else if (failure === "missing")
              harness.db
                .delete(providerAccountBindings)
                .where(eq(providerAccountBindings.id, snapshot.bindingId))
                .run();
            else if (failure === "revision")
              harness.db
                .update(providerAccountBindings)
                .set({ revision: snapshot.revision + 1 })
                .where(eq(providerAccountBindings.id, snapshot.bindingId))
                .run();
            else if (failure === "provider")
              harness.db
                .update(threads)
                .set({ providerId: "claude-code" })
                .where(eq(threads.id, data.thread.id))
                .run();
            else {
              const other = seedHostSession(harness.deps);
              if (failure === "binding-host")
                harness.db
                  .update(providerAccountBindings)
                  .set({ hostId: other.host.id })
                  .where(eq(providerAccountBindings.id, snapshot.bindingId))
                  .run();
              else {
                harness.db
                  .update(environments)
                  .set({ hostId: other.host.id })
                  .where(eq(environments.id, data.environment.id))
                  .run();
                otherRpc = registerHostRpcResponder(harness, {
                  hostId: other.host.id,
                  sessionId: other.session.id,
                  onMachineEnvironment: () => {},
                  handle: () => ({ ok: true, result: {} }),
                });
              }
            }
            const result = dispatch(harness, data, operation);
            if (operation !== "rename") expect(result).toBe(false);
            await flush();
            expect(data.rpc.requests).toEqual([]);
            expect(otherRpc?.requests ?? []).toEqual([]);
          } finally {
            otherRpc?.unregister();
            data.rpc.unregister();
          }
        });
      },
    );
  });

  it("uses the actual source provider to guard rename instead of an unrelated caller provider", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      try {
        dispatchThreadRenameCommand(harness.deps, {
          environment: data.environment,
          providerId: "unrelated-provider",
          threadId: data.thread.id,
          title: "Wrong source",
        });
        await flush();
        expect(data.rpc.requests).toEqual([]);
      } finally {
        data.rpc.unregister();
      }
    });
  });

  it("refuses a stale native thread recipient for bound unarchive", async () => {
    await withTestHarness(async (harness) => {
      const data = fixture(harness);
      try {
        expect(
          dispatchThreadUnarchiveCommand(harness.deps, {
            environment: data.environment,
            thread: data.thread,
            providerThreadId: "different-native-session",
          }),
        ).toBe(false);
        await flush();
        expect(data.rpc.requests).toEqual([]);
      } finally {
        data.rpc.unregister();
      }
    });
  });
});
