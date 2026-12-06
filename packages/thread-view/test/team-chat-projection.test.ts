import { describe, expect, it } from "vitest";
import {
  parseThreadEventRow,
  threadScope,
  type ThreadEventType,
} from "@bb/domain";
import { timelineRowSchema } from "@bb/server-contract";
import {
  buildEventProjection,
  resumeEventProjectionFold,
} from "../src/build-event-projection.js";
import {
  buildThreadTimelineFromEvents,
  startThreadTimelineProjectionFold,
} from "../src/build-thread-timeline.js";
import { EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT } from "../src/accepted-client-request-context.js";
import { getProjectionEntryMessages } from "../src/event-projection-flatten.js";
import { buildTimelineViewRows } from "../src/timeline-view.js";
import { formatThreadTimelineText } from "../src/format-timeline-text.js";
import {
  fromRows,
  createTimelineEventFactory,
} from "./timeline-test-harness.js";

const options = {
  completedTurnDisplay: "collapse",
  includeDiagnosticOperations: false,
  includeNestedRows: true,
  isLatestPage: true,
  omitSettledDelegationChildRows: false,
  summarizeShellCommands: true,
  threadName: "Origin",
  threadStatus: "idle",
  workspaceRoot: null,
} as const;

function event(
  type: ThreadEventType,
  data: Record<string, unknown>,
  seq: number,
  threadId = "origin-thread",
) {
  return parseThreadEventRow({
    id: "event-" + threadId + "-" + seq,
    type,
    threadId,
    scope: threadScope(),
    seq,
    createdAt: seq * 1000,
    data,
  });
}
function requested(seq = 2, intentId = "intent-1", threadId = "origin-thread") {
  return event(
    "client/team/requested",
    {
      intentId,
      clientMessageId: "client-" + intentId,
      teamId: "team-1",
      teamRevision: 7,
      input: [
        { type: "text", text: "Run the team", mentions: [] },
        {
          type: "localFile",
          path: "/workspace/design.md",
          name: "design.md",
          sizeBytes: 16,
        },
      ],
    },
    seq,
    threadId,
  );
}
function status(
  seq: number,
  revision: number,
  changes: Record<string, unknown> = {},
  threadId = "origin-thread",
) {
  return event(
    "system/team/status",
    {
      intentId: "intent-1",
      clientMessageId: "client-intent-1",
      requestId: null,
      generation: 0,
      revision,
      phase: "queued",
      rootTaskId: null,
      executionId: null,
      resultId: null,
      rawStatus: null,
      verdict: null,
      ...changes,
    },
    seq,
    threadId,
  );
}
const running = {
  requestId: "request-1",
  rootTaskId: "root-task-1",
  executionId: "execution-1",
  phase: "running",
};
const report = {
  ...running,
  phase: "report_received",
  resultId: "result-1",
  rawStatus: "succeeded",
  verdict: "pending",
};

function build(
  rows: ReturnType<typeof event>[],
  fold?: ReturnType<typeof startThreadTimelineProjectionFold>,
) {
  const events = fromRows(rows);
  return buildThreadTimelineFromEvents({
    acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
    contextWindowEvents: [],
    events,
    fold,
    options,
  });
}
function messages(rows: ReturnType<typeof event>[]) {
  return buildEventProjection(fromRows(rows), {
    threadName: "Origin",
    threadStatus: "idle",
    turnMessageDetail: "full",
  }).entries.flatMap(getProjectionEntryMessages);
}

describe("team chat origin projection", () => {
  it("shows one admitted user bubble without native acceptance, with truthful identity and attachment metadata", () => {
    const rows = [requested()];
    const result = build(rows);
    expect(result.rows).toHaveLength(1);
    expect(result.pendingSteers).toEqual([]);
    const row = result.rows[0]!;
    expect(row).toMatchObject({
      kind: "conversation",
      role: "user",
      turnId: null,
      turnRequest: null,
      text: "Run the team",
      teamRequest: {
        intentId: "intent-1",
        clientMessageId: "client-intent-1",
        teamId: "team-1",
        teamRevision: 7,
      },
      attachments: { localFiles: 1, localFilePaths: ["/workspace/design.md"] },
    });
    expect(timelineRowSchema.parse(row)).toEqual(row);
    expect(messages(rows)[0]).toMatchObject({
      scope: threadScope(),
      turnRequest: null,
    });
    expect(JSON.stringify(row)).not.toContain("providerThreadId");
    expect(JSON.stringify(row)).not.toContain("executionInput");
  });

  it("projects status-only queue history without inventing user text, even before a request exists", () => {
    const queued = status(1, 1);
    const result = build([queued]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      kind: "system",
      systemKind: "operation",
      operationKind: "generic",
      turnId: null,
      title: "Team request queued",
      status: "pending",
      teamStatus: { intentId: "intent-1", requestId: null, rootTaskId: null },
    });
    expect(result.rows.some((row) => row.kind === "conversation")).toBe(false);
    expect(
      build([queued, requested(2)]).rows.filter(
        (row) => row.kind === "conversation",
      ),
    ).toHaveLength(1);
  });

  it("folds the latest revision and ignores later stale or duplicate snapshots including their bounds", () => {
    const rows = [
      status(1, 1),
      requested(2),
      status(3, 5, { ...report, verdict: "accepted" }),
      status(4, 3, running),
      status(5, 5, { ...report, verdict: "rejected" }),
    ];
    const result = build(rows);
    const operations = result.rows.filter((row) => row.kind === "system");
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({
      id: "origin-thread:team-status:intent-1",
      sourceSeqStart: 1,
      sourceSeqEnd: 3,
      createdAt: 3000,
      status: "completed",
      completedAt: 3000,
      teamStatus: {
        revision: 5,
        requestId: "request-1",
        rootTaskId: "root-task-1",
        executionId: "execution-1",
        resultId: "result-1",
        rawStatus: "succeeded",
        verdict: "accepted",
      },
    });
    expect(timelineRowSchema.parse(operations[0])).toEqual(operations[0]);
    expect(
      result.rows.filter((row) => row.kind === "conversation"),
    ).toHaveLength(1);
  });

  it.each([
    ["succeeded", "pending", null],
    ["succeeded", "accepted", "completed"],
    ["succeeded", "rejected", "error"],
    ["failed", "accepted", "error"],
    ["interrupted", "accepted", "interrupted"],
  ])(
    "keeps report %s and verification %s distinct in the canonical row",
    (rawStatus, verdict, presentation) => {
      const row = build([status(1, 2, { ...report, rawStatus, verdict })])
        .rows[0];
      expect(row).toMatchObject({
        title: "Team report received",
        status: presentation,
        teamStatus: { rawStatus, verdict },
      });
      if (row?.kind !== "system") throw new Error("Expected a team status row");
      expect(row.detail).toContain("Verification: " + verdict);
      expect(row.detail).toContain("Raw status: " + rawStatus);
    },
  );

  it("does not infer team interruption from ordinary origin idle/error state or Stop events", () => {
    const native = createTimelineEventFactory({ threadId: "origin-thread" });
    const rows = [
      status(1, 2, running),
      native.systemThreadInterrupted({ seq: 2 }),
    ];
    for (const threadStatus of ["idle", "error"] as const) {
      const projection = buildEventProjection(fromRows(rows), {
        threadName: "Origin",
        threadStatus,
        turnMessageDetail: "full",
      });
      const operation = projection.entries
        .flatMap(getProjectionEntryMessages)
        .find((message) => message.kind === "operation" && message.teamStatus);
      expect(operation).toMatchObject({
        title: "Team running",
        status: "pending",
        completedAt: null,
        teamStatus: { revision: 2, phase: "running" },
      });
    }
    expect(
      build([
        status(1, 2, running),
        status(2, 3, { phase: "cancelled", generation: 1 }),
      ]).rows[0],
    ).toMatchObject({
      status: "interrupted",
      teamStatus: { phase: "cancelled", generation: 1, requestId: null },
    });
  });

  it("deduplicates admitted messages by intent and keeps different intents and threads separate", () => {
    const rows = [
      requested(1),
      requested(2),
      requested(3, "intent-2"),
      requested(4, "intent-1", "other-origin"),
      status(5, 8, report),
      status(6, 1, {}, "other-origin"),
    ];
    const result = build(rows);
    expect(
      result.rows.filter((row) => row.kind === "conversation"),
    ).toHaveLength(3);
    const statuses = result.rows.filter((row) => row.kind === "system");
    expect(statuses).toHaveLength(2);
    expect(statuses.map((row) => row.threadId).sort()).toEqual([
      "origin-thread",
      "other-origin",
    ]);
  });

  it("keeps full reload and incremental fold identical, including appended admission, verification and stale updates", () => {
    const rows = [status(1, 1)];
    const fold = startThreadTimelineProjectionFold({
      acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
      events: fromRows(rows),
      options,
    });
    const snapshots = [
      requested(2),
      status(3, 2, running),
      status(4, 3, report),
      status(5, 4, { ...report, verdict: "accepted" }),
      status(6, 2, running),
      requested(7),
    ];
    for (const row of snapshots) {
      expect(resumeEventProjectionFold(fold, fromRows([row]))).toBe(true);
      rows.push(row);
      expect(build(rows, fold)).toEqual(build(rows));
      expect(build(rows, fold)).toEqual(build(rows, fold));
    }
  });

  it("does not group team messages or progress into an overlapping real native turn", () => {
    const native = createTimelineEventFactory({
      threadId: "origin-thread",
      turnId: "native-turn",
    });
    const rows = [
      native.turnStarted({ seq: 1 }),
      requested(2),
      status(3, 1, running),
      native.assistantCompleted({ seq: 4, text: "Native reply" }),
      native.turnCompleted({ seq: 5 }),
    ];
    const projection = buildEventProjection(fromRows(rows), {
      threadName: "Origin",
      threadStatus: "idle",
      turnMessageDetail: "full",
    });
    const teamEntries = projection.entries.filter(
      (entry) =>
        entry.kind === "projected-message" &&
        ((entry.message.kind === "user" && entry.message.teamRequest) ||
          (entry.message.kind === "operation" && entry.message.teamStatus)),
    );
    expect(teamEntries).toHaveLength(2);
    const result = build(rows);
    expect(
      result.rows
        .filter((row) => row.kind === "conversation" && row.role === "user")
        .every((row) => row.turnId === null),
    ).toBe(true);
    expect(
      result.rows
        .filter((row) => row.kind === "turn")
        .every((row) => row.turnId === "native-turn"),
    ).toBe(true);
  });

  it("rejects private input at decoding and renders existing generic rows through the text/view consumers", () => {
    expect(() =>
      event(
        "client/team/requested",
        {
          intentId: "intent-1",
          clientMessageId: "client-1",
          teamId: "team-1",
          teamRevision: 1,
          input: [
            {
              type: "text",
              text: "private",
              mentions: [],
              visibility: "agent-only",
            },
          ],
        },
        1,
      ),
    ).toThrow();
    const result = build([requested(1), status(2, 1, report)]);
    expect(buildTimelineViewRows(result.rows)).toBeDefined();
    expect(formatThreadTimelineText(result.rows)).toContain("Run the team");
    expect(formatThreadTimelineText(result.rows)).toContain(
      "Verification: pending",
    );
  });
});
