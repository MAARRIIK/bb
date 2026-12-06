import { describe, expect, it } from "vitest";
import {
  timelineConversationRowSchema,
  timelineRowSchema,
  timelineUserConversationRowSchema,
} from "../src/thread-timeline.js";

const teamRequest = {
  intentId: "intent-1",
  clientMessageId: "message-1",
  teamId: "team-1",
  teamRevision: 1,
};
const nativeRequest = { isGrouped: false, kind: "message", status: "accepted" };
const base = {
  id: "user-message",
  kind: "conversation",
  role: "user",
  threadId: "origin-thread",
  turnId: null,
  sourceSeqStart: 1,
  sourceSeqEnd: 1,
  startedAt: 1000,
  createdAt: 1000,
  messageSeq: 1,
  text: "Run the project team",
  attachments: null,
  initiator: "user",
  senderThreadId: null,
  systemMessageKind: "unlabeled",
  systemMessageSubject: null,
  mentions: [],
};

const userRowSchemas = [
  ["user", timelineUserConversationRowSchema],
  ["conversation", timelineConversationRowSchema],
  ["timeline", timelineRowSchema],
] as const;

describe.each(userRowSchemas)(
  "team user row through %s schema",
  (_name, schema) => {
    it("accepts team identity without inventing a native request or turn", () => {
      const row = { ...base, turnRequest: null, teamRequest };
      expect(schema.parse(row)).toEqual(row);
    });

    it("keeps ordinary accepted native user messages compatible", () => {
      const row = {
        ...base,
        turnId: "native-turn",
        turnRequest: nativeRequest,
      };
      expect(schema.parse(row)).toEqual(row);
    });

    it("rejects a user bubble with neither team nor native request identity", () => {
      expect(schema.safeParse({ ...base, turnRequest: null }).success).toBe(
        false,
      );
    });

    it("rejects simultaneous team and native request identities", () => {
      expect(
        schema.safeParse({ ...base, turnRequest: nativeRequest, teamRequest })
          .success,
      ).toBe(false);
    });

    it("rejects a team-origin message attributed to a native turn", () => {
      expect(
        schema.safeParse({
          ...base,
          turnId: "native-turn",
          turnRequest: null,
          teamRequest,
        }).success,
      ).toBe(false);
    });

    it("does not accept private input inside public team request metadata", () => {
      expect(
        schema.safeParse({
          ...base,
          turnRequest: null,
          teamRequest: {
            ...teamRequest,
            input: [
              {
                type: "text",
                text: "private execution context",
                mentions: [],
                visibility: "agent-only",
              },
            ],
          },
        }).success,
      ).toBe(false);
    });
  },
);

it("retains assistant messages with null native request and no team metadata", () => {
  const row = {
    id: "assistant-message",
    kind: "conversation",
    role: "assistant",
    threadId: "native-thread",
    turnId: "native-turn",
    sourceSeqStart: 2,
    sourceSeqEnd: 2,
    startedAt: 2000,
    createdAt: 2000,
    messageSeq: 2,
    text: "Native answer",
    attachments: null,
    turnRequest: null,
  };
  expect(timelineConversationRowSchema.parse(row)).toEqual(row);
  expect(timelineRowSchema.parse(row)).toEqual(row);
});
