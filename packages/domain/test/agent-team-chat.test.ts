import { describe, expect, it } from "vitest";
import {
  AGENT_TEAM_CHAT_MAX_INPUT_PARTS,
  AGENT_TEAM_CHAT_MAX_TEXT_LENGTH,
  agentTeamChatIdentifierSchema,
  agentTeamChatInputBudgetError,
  agentTeamChatInputSchema,
  agentTeamChatRequestedEventDataSchema,
  agentTeamChatStatusEventDataSchema,
  buildThreadEvent,
  buildThreadEventRow,
  parseStoredThreadEvent,
  promptInputSchema,
  systemEventTypeValues,
  threadEventSchema,
  threadEventTypeSchema,
  threadScope,
  turnScope,
} from "../src/index.js";

function requested() {
  return {
    intentId: "team-intent-1",
    clientMessageId: "message-1",
    teamId: "team-1",
    teamRevision: 1,
    input: [
      { type: "text" as const, text: "Run the selected team", mentions: [] },
    ],
  };
}
function status() {
  return {
    intentId: "team-intent-1",
    clientMessageId: "message-1",
    requestId: null,
    generation: 0,
    revision: 1,
    phase: "preparing_environment" as const,
    rootTaskId: null,
    executionId: null,
    resultId: null,
    rawStatus: null,
    verdict: null,
  };
}
function report() {
  return {
    ...status(),
    requestId: "request-1",
    rootTaskId: "task-1",
    executionId: "execution-1",
    resultId: "result-1",
    phase: "report_received" as const,
    rawStatus: "succeeded" as const,
    verdict: "pending" as const,
  };
}

describe("team chat public payloads", () => {
  it.each([
    "",
    " leading",
    "trailing ",
    "embedded\nnewline",
    "embedded\u0000nul",
    "embedded\u007fdel",
    "embedded\u0085control",
    "x".repeat(129),
  ])("rejects an invalid correlation identifier %j", (value) => {
    expect(agentTeamChatIdentifierSchema.safeParse(value).success).toBe(false);
  });

  it("preserves opaque non-control identifiers without normalizing their value", () => {
    expect(agentTeamChatIdentifierSchema.parse("team-intent:а/b")).toBe(
      "team-intent:а/b",
    );
  });

  it("rejects private execution metadata and agent-only parts instead of publishing them", () => {
    const privateFields = {
      accountBindingId: "private-binding",
      roleAccountBindings: {},
      executionInput: [],
    };
    for (const [name, value] of Object.entries(privateFields))
      expect(
        agentTeamChatRequestedEventDataSchema.safeParse({
          ...requested(),
          [name]: value,
        }).success,
      ).toBe(false);
    for (const part of [
      { type: "text", text: "private instruction", mentions: [] },
      { type: "image", url: "https://example.test/image.png" },
      { type: "localImage", path: "/workspace/image.png" },
      { type: "localFile", path: "/workspace/file.txt" },
    ]) {
      expect(
        agentTeamChatInputSchema.safeParse([
          { ...part, visibility: "agent-only" },
        ]).success,
      ).toBe(false);
      expect(
        agentTeamChatInputSchema.safeParse([
          { ...part, accountBindingId: "private" },
        ]).success,
      ).toBe(false);
    }
  });

  it("keeps visible attachment and mention metadata in the canonical public input", () => {
    const input = [
      {
        type: "text",
        text: "Read file",
        mentions: [
          {
            start: 5,
            end: 9,
            resource: {
              kind: "path",
              source: "workspace",
              entryKind: "file",
              path: "/workspace/file.txt",
              label: "file",
            },
          },
        ],
      },
      {
        type: "localFile",
        path: "/workspace/file.txt",
        sourceProjectId: "project-1",
        hostId: "host-1",
        name: "file.txt",
        sizeBytes: 16,
        mimeType: "text/plain",
      },
    ];
    expect(
      agentTeamChatRequestedEventDataSchema.parse({ ...requested(), input })
        .input,
    ).toEqual(input);
  });

  it("bounds aggregate text and part counts independently and shares the budget with private execution input", () => {
    const text = "a".repeat(AGENT_TEAM_CHAT_MAX_TEXT_LENGTH);
    const exact = promptInputSchema.parse({
      type: "text",
      text,
      visibility: "agent-only",
    });
    expect(agentTeamChatInputBudgetError([exact])).toBeNull();
    expect(
      agentTeamChatInputSchema.safeParse([{ type: "text", text }]).success,
    ).toBe(true);
    expect(
      agentTeamChatInputBudgetError([
        exact,
        promptInputSchema.parse({ type: "text", text: "b" }),
      ]),
    ).toBe("text_too_long");
    expect(agentTeamChatInputBudgetError([])).toBe("empty_input");
    const parts = Array.from({ length: AGENT_TEAM_CHAT_MAX_INPUT_PARTS }, () =>
      promptInputSchema.parse({ type: "localFile", path: "/file" }),
    );
    expect(agentTeamChatInputBudgetError(parts)).toBeNull();
    expect(agentTeamChatInputBudgetError([...parts, parts[0]!])).toBe(
      "too_many_parts",
    );
  });

  it("counts UTF-8 bytes of serialized non-text input rather than text characters alone", () => {
    const part = promptInputSchema.parse({
      type: "localFile",
      path: "é".repeat(262_144),
    });
    expect(
      agentTeamChatInputBudgetError(Array.from({ length: 128 }, () => part)),
    ).toBe("serialized_input_too_large");
  });

  it("requires explicit nulls and positive safe revisions without inventing default status facts", () => {
    expect(agentTeamChatStatusEventDataSchema.parse(status())).toEqual(
      status(),
    );
    for (const name of [
      "requestId",
      "rootTaskId",
      "executionId",
      "resultId",
      "rawStatus",
      "verdict",
    ]) {
      const payload: Record<string, unknown> = status();
      delete payload[name];
      expect(
        agentTeamChatStatusEventDataSchema.safeParse(payload).success,
      ).toBe(false);
    }
    for (const revision of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(
        agentTeamChatRequestedEventDataSchema.safeParse({
          ...requested(),
          teamRevision: revision,
        }).success,
      ).toBe(false);
      expect(
        agentTeamChatStatusEventDataSchema.safeParse({ ...status(), revision })
          .success,
      ).toBe(false);
    }
    expect(
      agentTeamChatStatusEventDataSchema.safeParse({
        ...status(),
        generation: -1,
      }).success,
    ).toBe(false);
  });

  it.each(["queued", "stopping", "failed", "cancelled"])(
    "represents %s routing intent before request materialization",
    (phase) => {
      expect(
        agentTeamChatStatusEventDataSchema.parse({ ...status(), phase }),
      ).toEqual({ ...status(), phase });
    },
  );

  it("rejects partial request hierarchies and impossible running or preparation facts", () => {
    for (const changes of [
      { rootTaskId: "task-1" },
      { executionId: "execution-1" },
      { phase: "running" },
      { phase: "starting" },
      {
        phase: "preparing_environment",
        requestId: "request-1",
        rootTaskId: "task-1",
      },
    ])
      expect(
        agentTeamChatStatusEventDataSchema.safeParse({
          ...status(),
          ...changes,
        }).success,
      ).toBe(false);
    expect(
      agentTeamChatStatusEventDataSchema.parse({
        ...status(),
        phase: "running",
        requestId: "request-1",
        rootTaskId: "task-1",
        executionId: "execution-1",
      }).phase,
    ).toBe("running");
  });

  it("keeps raw completion separate from verification and requires complete report evidence", () => {
    expect(agentTeamChatStatusEventDataSchema.parse(report()).verdict).toBe(
      "pending",
    );
    expect(
      agentTeamChatStatusEventDataSchema.parse({
        ...report(),
        rawStatus: "failed",
        verdict: "accepted",
      }).rawStatus,
    ).toBe("failed");
    expect(
      agentTeamChatStatusEventDataSchema.parse({
        ...report(),
        rawStatus: "interrupted",
        verdict: "rejected",
      }).verdict,
    ).toBe("rejected");
    for (const name of [
      "requestId",
      "rootTaskId",
      "executionId",
      "resultId",
      "rawStatus",
      "verdict",
    ])
      expect(
        agentTeamChatStatusEventDataSchema.safeParse({
          ...report(),
          [name]: null,
        }).success,
      ).toBe(false);
    expect(
      agentTeamChatStatusEventDataSchema.safeParse({
        ...report(),
        phase: "running",
      }).success,
    ).toBe(false);
    expect(
      agentTeamChatStatusEventDataSchema.safeParse({
        ...report(),
        verdict: "unverified",
      }).success,
    ).toBe(false);
    expect(
      agentTeamChatStatusEventDataSchema.safeParse({
        ...report(),
        rawStatus: "cancelled",
      }).success,
    ).toBe(false);
  });
});

describe("server-owned team timeline events", () => {
  const cases = [
    { type: "client/team/requested" as const, ...requested() },
    { type: "system/team/status" as const, ...report() },
  ];
  it.each(cases)(
    "round-trips $type at thread scope without native turn or session identity",
    (data) => {
      expect(systemEventTypeValues).toContain(data.type);
      expect(threadEventTypeSchema.parse(data.type)).toBe(data.type);
      const event = threadEventSchema.parse({
        ...data,
        threadId: "origin-thread",
        scope: threadScope(),
      });
      const row = buildThreadEventRow({
        id: "event-1",
        threadId: event.threadId,
        scope: event.scope,
        seq: 1,
        createdAt: 1,
        event,
      });
      expect(buildThreadEvent(row)).toEqual(event);
      expect(
        parseStoredThreadEvent({
          type: event.type,
          threadId: event.threadId,
          scope: event.scope,
          data: row.data,
        }),
      ).toEqual(event);
      expect(event).not.toHaveProperty("providerThreadId");
      expect(event).not.toHaveProperty("turnId");
      expect(
        threadEventSchema.safeParse({
          ...event,
          scope: turnScope("native-turn"),
        }).success,
      ).toBe(false);
      for (const nativeField of [
        "providerThreadId",
        "turnId",
        "providerSessionId",
      ])
        expect(
          threadEventSchema.safeParse({
            ...event,
            [nativeField]: "native-identity",
          }).success,
        ).toBe(false);
    },
  );
});
