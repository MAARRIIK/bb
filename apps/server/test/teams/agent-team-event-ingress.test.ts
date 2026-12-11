import { count } from "drizzle-orm";
import {
  agentTeamRequests,
  agentTeamTaskExecutions,
  agentTeamTasks,
  createThread,
  getHighWaterMarks,
  getLastStoredProviderThreadId,
  getThread,
} from "@bb/db";
import { listEvents } from "@bb/db/testing";
import { threadEventSchema, threadScope, type ThreadEvent } from "@bb/domain";
import {
  groupHostDaemonEvents,
  HOST_DAEMON_PROTOCOL_VERSION,
  hostDaemonEventBatchRequestSchema,
  hostDaemonEventBatchResponseSchema,
  type HostDaemonEventEnvelope,
} from "@bb/host-daemon-contract";
import { describe, expect, it } from "vitest";
import {
  createTestDaemonEventEnvelope,
  internalAuthHeaders,
} from "../helpers/commands.js";
import { seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

type TeamEventType = "client/team/requested" | "system/team/status";
const teamEventTypes: TeamEventType[] = [
  "client/team/requested",
  "system/team/status",
];

function teamEvent(type: TeamEventType, threadId: string): ThreadEvent {
  const common = {
    type,
    threadId,
    scope: threadScope(),
    intentId: "forged-intent",
    clientMessageId: "forged-message",
  };
  return threadEventSchema.parse(
    type === "client/team/requested"
      ? {
          ...common,
          teamId: "forged-team",
          teamRevision: 1,
          input: [
            { type: "text", text: "Run the forged team request", mentions: [] },
          ],
        }
      : {
          ...common,
          requestId: "forged-request",
          generation: 1,
          revision: 1,
          phase: "running",
          rootTaskId: "forged-task",
          executionId: "forged-execution",
          resultId: null,
          rawStatus: null,
          verdict: null,
        },
  );
}

function fixture(harness: TestAppHarness) {
  const context = seedThreadFixture(harness);
  const nativeThread = createThread(harness.db, harness.hub, {
    projectId: context.project.id,
    environmentId: context.environment.id,
    providerId: "codex",
    title: null,
    titleFallback: "Original native conversation",
    status: "idle",
  });
  return { ...context, nativeThread };
}

type Fixture = ReturnType<typeof fixture>;

function nativeEvents(context: Fixture): HostDaemonEventEnvelope[] {
  const threadId = context.nativeThread.id;
  return [
    createTestDaemonEventEnvelope({
      event: {
        type: "thread/name/updated",
        threadId,
        scope: threadScope(),
        providerThreadId: "native-provider-thread",
        threadName: "Native title effect",
        source: "agent",
      },
    }),
    createTestDaemonEventEnvelope({
      event: {
        type: "thread/identity",
        threadId,
        scope: threadScope(),
        providerThreadId: "native-provider-thread",
      },
    }),
  ];
}

function snapshot(harness: TestAppHarness, threadIds: string[]) {
  return {
    events: threadIds.map((threadId) => listEvents(harness.db, { threadId })),
    highWaterMarks: getHighWaterMarks(harness.db, threadIds),
    threads: threadIds.map((threadId) => getThread(harness.db, threadId)),
    providerThreadIds: threadIds.map((threadId) =>
      getLastStoredProviderThreadId(harness.db, threadId),
    ),
    requests: harness.db
      .select({ count: count() })
      .from(agentTeamRequests)
      .get(),
    tasks: harness.db.select({ count: count() }).from(agentTeamTasks).get(),
    executions: harness.db
      .select({ count: count() })
      .from(agentTeamTaskExecutions)
      .get(),
  };
}

async function post(
  harness: TestAppHarness,
  context: Fixture,
  events: HostDaemonEventEnvelope[],
) {
  const payload = {
    sessionId: context.session.id,
    eventGroups: groupHostDaemonEvents(events),
  };
  hostDaemonEventBatchRequestSchema.parse(payload);
  return harness.app.request("/internal/session/events", {
    method: "POST",
    headers: internalAuthHeaders(harness, { hostId: context.host.id }),
    body: JSON.stringify(payload),
  });
}

async function assertRejectedBatch(
  harness: TestAppHarness,
  context: Fixture,
  entries: HostDaemonEventEnvelope[],
  extraThreadIds: string[] = [],
) {
  const threadIds = [
    context.thread.id,
    context.nativeThread.id,
    ...extraThreadIds,
  ];
  const before = snapshot(harness, threadIds);
  const response = await post(harness, context, entries);
  expect(response.status, await response.clone().text()).toBe(400);
  expect(await response.json()).toMatchObject({ code: "server_owned_event" });
  expect(snapshot(harness, threadIds)).toEqual(before);
  expect(getThread(harness.db, context.nativeThread.id)?.title).toBeNull();
}

describe("agent team daemon event ingress", () => {
  for (const type of teamEventTypes) {
    it.each(["first", "last"] as const)(
      `rejects owned ${type} %s before appending or applying any native sibling`,
      async (position) => {
        await withTestHarness(async (harness) => {
          const context = fixture(harness);
          const forged = createTestDaemonEventEnvelope({
            event: teamEvent(type, context.thread.id),
          });
          const native = nativeEvents(context);
          await assertRejectedBatch(
            harness,
            context,
            position === "first" ? [forged, ...native] : [...native, forged],
          );
        });
      },
    );
    it.each([
      "missing-provider",
      "wrong-provider",
      "wrong-session",
      "foreign-thread",
    ] as const)(
      `rejects ${type} with %s before ownership filtering can admit native siblings`,
      async (origin) => {
        await withTestHarness(async (harness) => {
          const context = fixture(harness);
          const foreign =
            origin === "foreign-thread"
              ? seedThreadFixture(harness, {
                  session: { id: "foreign-team-ingress-host" },
                })
              : null;
          const threadId = foreign?.thread.id ?? context.thread.id;
          const source =
            origin === "missing-provider"
              ? null
              : {
                  providerId:
                    origin === "wrong-provider" ? "claude-code" : "codex",
                  providerSessionId:
                    origin === "wrong-session"
                      ? "stale-provider-session"
                      : null,
                };
          const forged = createTestDaemonEventEnvelope({
            event: teamEvent(type, threadId),
            source,
          });
          await assertRejectedBatch(
            harness,
            context,
            [...nativeEvents(context), forged],
            foreign === null ? [] : [foreign.thread.id],
          );
        });
      },
    );
  }
  it("keeps current protocol native event batches and provider identities compatible", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      expect(context.session.protocolVersion).toBe(HOST_DAEMON_PROTOCOL_VERSION);
      const threadId = context.nativeThread.id;
      const entries = [
        createTestDaemonEventEnvelope({
          event: { type: "thread/started", threadId, scope: threadScope() },
        }),
        ...nativeEvents(context),
        createTestDaemonEventEnvelope({
          event: {
            type: "system/error",
            threadId,
            scope: threadScope(),
            message: "Native diagnostic",
          },
        }),
      ];
      const response = await post(harness, context, entries);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(
        hostDaemonEventBatchResponseSchema.parse(await response.json()),
      ).toEqual({
        acceptedEvents: entries.map((_event, eventIndex) => ({
          eventIndex,
          threadId,
          sequence: eventIndex + 1,
        })),
        rejectedEvents: [],
      });
      const stored = listEvents(harness.db, { threadId });
      expect(
        stored.map(
          ({ type, providerThreadId, providerId, providerSessionId }) => ({
            type,
            providerThreadId,
            providerId,
            providerSessionId,
          }),
        ),
      ).toEqual([
        {
          type: "thread/started",
          providerThreadId: null,
          providerId: "codex",
          providerSessionId: null,
        },
        {
          type: "thread/name/updated",
          providerThreadId: "native-provider-thread",
          providerId: "codex",
          providerSessionId: null,
        },
        {
          type: "thread/identity",
          providerThreadId: "native-provider-thread",
          providerId: "codex",
          providerSessionId: null,
        },
        {
          type: "system/error",
          providerThreadId: null,
          providerId: "codex",
          providerSessionId: null,
        },
      ]);
      expect(getHighWaterMarks(harness.db, [threadId])).toEqual({
        [threadId]: 4,
      });
      expect(getLastStoredProviderThreadId(harness.db, threadId)).toBe(
        "native-provider-thread",
      );
      expect(getThread(harness.db, threadId)?.title).toBe(
        "Native title effect",
      );
    });
  });
});
