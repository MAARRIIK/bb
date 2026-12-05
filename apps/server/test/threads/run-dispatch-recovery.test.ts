import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getAppSettings,
  getThread,
  getThreadRunDispatch,
  hosts,
  listQueuedThreadMessages,
  setAppSettings,
} from "@bb/db";
import { threadScope, turnScope } from "@bb/domain";
import { createClientTurnRequestId } from "../../src/services/threads/thread-events.js";
import { eq } from "drizzle-orm";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  groupHostDaemonEvents,
} from "@bb/host-daemon-contract";
import { runLiveHostCommand } from "../../src/services/hosts/live-command.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import {
  retryFailedTurn,
  retryTurnAfterRestart,
} from "../../src/services/threads/turn-retry.js";
import {
  buildLastFailedDispatch,
  buildTurnFailedEvent,
} from "../../src/services/threads/turn-failed.js";
import { requestThreadStopForCurrentState } from "../../src/services/threads/thread-lifecycle.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import {
  internalAuthHeaders,
  registerTestHostRpcCapture,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { textInput } from "../helpers/prompt-input.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

afterEach(() => vi.restoreAllMocks());

function fixture(harness: TestAppHarness, cold = false) {
  const { host, session } = seedHostSession(harness.deps);
  const { project } = seedProjectWithSource(harness.deps, { hostId: host.id });
  const environment = seedEnvironment(harness.deps, {
    hostId: host.id,
    projectId: project.id,
    path: "/tmp/run-recovery",
    status: "ready",
  });
  const thread = seedThread(harness.deps, {
    environmentId: environment.id,
    projectId: project.id,
    status: "idle",
  });
  if (!cold)
    seedThreadRuntimeState(harness.deps, {
      threadId: thread.id,
      environmentId: environment.id,
      providerThreadId: "provider-recovery",
    });
  setAppSettings(harness.db, {
    ...getAppSettings(harness.db),
    resumeThreadsAfterRestart: true,
  });
  return { host, session, environment, thread };
}

function current(harness: TestAppHarness, threadId: string) {
  const thread = getThread(harness.db, threadId);
  if (thread === null) throw new Error("Missing thread");
  return thread;
}

async function send(
  harness: TestAppHarness,
  threadId: string,
  text = "Perform the operation once",
) {
  await acceptThreadSendRequest(harness.deps, {
    thread: current(harness, threadId),
    payload: {
      input: textInput(text),
      mode: "auto",
      model: "gpt-5",
      permissionMode: "full",
      reasoningLevel: "medium",
      serviceTier: "default",
    },
  });
  const queued = await waitForQueuedCommand(
    harness,
    ({ command }) =>
      (command.type === "thread.start" || command.type === "turn.submit") &&
      command.threadId === threadId,
  );
  if (
    queued.command.type !== "thread.start" &&
    queued.command.type !== "turn.submit"
  )
    throw new Error("Missing run command");
  return { queued, command: queued.command };
}

let restartNumber = 0;
async function restart(harness: TestAppHarness, hostId: string) {
  const response = await harness.app.request("/internal/session/open", {
    method: "POST",
    headers: internalAuthHeaders(harness, { hostId }),
    body: JSON.stringify({
      hostId,
      instanceId: `recovery-${++restartNumber}`,
      hostName: "Test",
      hasMachineCredential: false,
      platform: "darwin",
      dataDir: "/tmp/run-recovery-host",
      localApiPort: null,
      protocolVersion: HOST_DAEMON_PROTOCOL_VERSION,
      activeThreads: [],
      openThreadWork: [],
    }),
  });
  expect(response.status).toBe(201);
  const result: unknown = await response.json();
  if (
    typeof result !== "object" ||
    result === null ||
    !("sessionId" in result) ||
    typeof result.sessionId !== "string"
  )
    throw new Error("Missing session");
  registerTestHostRpcCapture(harness.deps, {
    hostId,
    sessionId: result.sessionId,
  });
  await runQueuedMessageDispatch(harness.deps, {
    kind: "host-connected",
    hostId,
  });
  await runQueuedMessageDispatch(harness.deps, {
    kind: "time-reached",
    now: Date.now() + 60_000,
  });
  return result.sessionId;
}

describe("durable run dispatch recovery", () => {
  it("records a proven pre-send failure and permits a later dispatch of that request", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const first = await send(harness, f.thread.id);
      await reportQueuedCommandSuccess(harness, first.queued, {
        trace: { spans: [] },
      });
      const command = {
        ...first.command,
        requestId: createClientTurnRequestId(),
      };
      harness.db
        .update(hosts)
        .set({ phase: "removing" })
        .where(eq(hosts.id, f.host.id))
        .run();
      const rpc = vi.spyOn(harness.hub, "requestHostOnlineRpc");
      await expect(
        runLiveHostCommand(harness.deps, {
          command,
          hostId: f.host.id,
          timeoutMs: 1_000,
        }),
      ).rejects.toBeInstanceOf(Error);
      expect(rpc).not.toHaveBeenCalled();
      expect(getThreadRunDispatch(harness.db, command)?.state).toBe(
        "not-started",
      );
      harness.db
        .update(hosts)
        .set({ phase: "active" })
        .where(eq(hosts.id, f.host.id))
        .run();
      const retried = runLiveHostCommand(harness.deps, {
        command,
        hostId: f.host.id,
        timeoutMs: 1_000,
      });
      const queued = await waitForQueuedCommand(
        harness,
        ({ command: next }) =>
          next.type === "turn.submit" && next.requestId === command.requestId,
      );
      await reportQueuedCommandSuccess(harness, queued, {
        trace: { spans: [] },
      });
      await retried;
      expect(getThreadRunDispatch(harness.db, command)?.state).toBe("accepted");
      expect(rpc).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    "turn_start_unconfirmed",
    "command_timeout",
    "request_cancelled",
    "live_command_failed",
  ])("keeps %s after the send boundary uncertain", async (errorCode) => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const { queued, command } = await send(harness, f.thread.id);
      await reportQueuedCommandError(harness, queued, {
        errorCode,
        errorMessage: "Outcome unknown",
      });
      expect(getThreadRunDispatch(harness.db, command)?.state).toBe(
        "uncertain",
      );
      await restart(harness, f.host.id);
      await restart(harness, f.host.id);
      expect(listQueuedThreadMessages(harness.db, f.thread.id)).toEqual([]);
      expect(getThreadRunDispatch(harness.db, command)?.state).toBe(
        "uncertain",
      );
    });
  });

  it.each([false, true])(
    "does not repeat uncertain dispatch after two restarts, cold=%s",
    async (cold) => {
      await withTestHarness(async (harness) => {
        const f = fixture(harness, cold);
        const rpc = vi.spyOn(harness.hub, "requestHostOnlineRpc");
        const { command } = await send(harness, f.thread.id);
        expect(getThreadRunDispatch(harness.db, command)?.state).toBe(
          "uncertain",
        );
        harness.hub.unregisterDaemon(f.session.id);
        await restart(harness, f.host.id);
        const sessionId = await restart(harness, f.host.id);
        expect(getThreadRunDispatch(harness.db, command)?.state).toBe(
          "uncertain",
        );
        expect(listQueuedThreadMessages(harness.db, f.thread.id)).toEqual([]);
        expect(buildTurnFailedEvent(harness.db, f.thread.id)).toBeNull();
        expect(buildLastFailedDispatch(harness.db, f.thread.id)).toBeNull();

        const response = await harness.app.request("/internal/session/events", {
          method: "POST",
          headers: internalAuthHeaders(harness, { hostId: f.host.id }),
          body: JSON.stringify({
            sessionId,
            eventGroups: groupHostDaemonEvents([
              {
                source: { providerId: "codex", providerSessionId: null },
                threadId: f.thread.id,
                event: {
                  type: "turn/started",
                  threadId: f.thread.id,
                  providerThreadId: "provider-recovery",
                  scope: turnScope("child-turn"),
                  parentToolCallId: "spawn-call",
                },
              },
              {
                source: { providerId: "codex", providerSessionId: null },
                threadId: f.thread.id,
                event: {
                  type: "turn/completed",
                  threadId: f.thread.id,
                  providerThreadId: "provider-recovery",
                  scope: turnScope("child-turn"),
                  status: "completed",
                },
              },
              {
                source: { providerId: "codex", providerSessionId: null },
                threadId: f.thread.id,
                event: {
                  type: "thread/name/updated",
                  threadId: f.thread.id,
                  providerThreadId: "provider-recovery",
                  scope: threadScope(),
                  threadName: "Other event",
                  source: "agent",
                },
              },
            ]),
          }),
        });
        expect(response.status).toBe(200);
        await runQueuedMessageDispatch(harness.deps, {
          kind: "thread-ready",
          threadId: f.thread.id,
        });
        expect(getThreadRunDispatch(harness.db, command)?.state).toBe(
          "uncertain",
        );
        expect(getThread(harness.db, f.thread.id)?.status).toBe("error");
        await expect(
          runLiveHostCommand(harness.deps, {
            command,
            hostId: f.host.id,
            timeoutMs: 1_000,
          }),
        ).rejects.toMatchObject({
          body: { code: "run_dispatch_already_claimed" },
        });
        await expect(
          retryTurnAfterRestart(harness.deps, {
            thread: current(harness, f.thread.id),
            continuation: "Continue",
            request: { turnRequestId: null, sendAt: null, reason: "restart" },
          }),
        ).rejects.toMatchObject({ body: { code: "run_dispatch_uncertain" } });
        expect(
          rpc.mock.calls.filter(
            ([args]) =>
              args.message.command.type === "thread.start" ||
              args.message.command.type === "turn.submit",
          ),
        ).toHaveLength(1);
      });
    },
  );

  it("records accepted RPC results and uses continuation even when the acceptance event was lost", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const { queued, command } = await send(harness, f.thread.id);
      await reportQueuedCommandSuccess(harness, queued, {
        trace: { spans: [] },
      });
      expect(getThreadRunDispatch(harness.db, command)?.state).toBe("accepted");
      await restart(harness, f.host.id);
      const next = await waitForQueuedCommand(
        harness,
        ({ command: next }) =>
          next.type === "turn.submit" && next.threadId === f.thread.id,
      );
      expect(next.command).toMatchObject({
        input: [{ text: expect.stringContaining("bb restarted") }],
      });
      expect(next.command).not.toMatchObject({ requestId: command.requestId });
    });
  });

  it("allows explicit retry as a fresh intent without altering the uncertain receipt", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const { command } = await send(harness, f.thread.id);
      harness.hub.unregisterDaemon(f.session.id);
      await restart(harness, f.host.id);
      await retryFailedTurn(harness.deps, {
        thread: current(harness, f.thread.id),
        request: { turnRequestId: null, sendAt: null, reason: "explicit" },
      });
      const next = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === f.thread.id,
      );
      expect(next.command).toMatchObject({
        input: [{ text: expect.stringContaining("may already have started") }],
      });
      if (next.command.type !== "turn.submit") throw new Error("Missing retry");
      expect(next.command.requestId).not.toBe(command.requestId);
      expect(getThreadRunDispatch(harness.db, command)?.state).toBe(
        "uncertain",
      );
      expect(getThreadRunDispatch(harness.db, next.command)?.state).toBe(
        "uncertain",
      );
    });
  });

  it("keeps proven door rejection retryable with the original input", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const { queued, command } = await send(harness, f.thread.id);
      await reportQueuedCommandError(harness, queued, {
        errorCode: "rate_limited",
        errorMessage: "Not started",
      });
      expect(getThreadRunDispatch(harness.db, command)?.state).toBe(
        "not-started",
      );
      expect(buildTurnFailedEvent(harness.db, f.thread.id)?.inputAccepted).toBe(
        false,
      );
      await retryFailedTurn(harness.deps, {
        thread: current(harness, f.thread.id),
        request: { turnRequestId: null, sendAt: null, reason: "retry" },
      });
      const next = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === f.thread.id,
      );
      expect(next.command).toMatchObject({
        input: [{ text: "Perform the operation once" }],
      });
    });
  });

  it("does not resurrect a stopped uncertain request; a new user message gets a new intent", async () => {
    await withTestHarness(async (harness) => {
      const f = fixture(harness);
      const { command } = await send(harness, f.thread.id);
      requestThreadStopForCurrentState(
        harness.deps,
        current(harness, f.thread.id),
      );
      const stop = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.stop" && command.threadId === f.thread.id,
      );
      await reportQueuedCommandSuccess(harness, stop, {
        providerCheckpointId: null,
      });
      await restart(harness, f.host.id);
      await restart(harness, f.host.id);
      expect(current(harness, f.thread.id).status).toBe("idle");
      expect(listQueuedThreadMessages(harness.db, f.thread.id)).toEqual([]);
      expect(getThreadRunDispatch(harness.db, command)?.state).toBe(
        "uncertain",
      );
      const next = await send(harness, f.thread.id, "New authorized message");
      expect(next.command.requestId).not.toBe(command.requestId);
    });
  });
});
