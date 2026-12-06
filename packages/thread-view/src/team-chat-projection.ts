import type { AgentTeamChatStatusEventData, ThreadEvent } from "@bb/domain";
import type { EventMeta } from "./event-decode.js";
import type {
  EventProjectionMessage,
  EventProjectionOperationMessage,
  EventProjectionUserMessage,
} from "./event-projection-types.js";
import { messageId } from "./format-helpers.js";
import { buildAttachments, parsePromptInput } from "./user-message-parsing.js";

export interface TeamChatProjectionState {
  messages: EventProjectionMessage[];
  teamStatusesByIntent: Map<string, EventProjectionOperationMessage>;
}

export function parseTeamChatUserMessage(
  event: Extract<ThreadEvent, { type: "client/team/requested" }>,
  meta: EventMeta,
): EventProjectionUserMessage | null {
  const parsed = parsePromptInput(event.input);
  if (parsed === null) return null;
  return {
    kind: "user",
    id: messageId(event.threadId, "team-user", event.intentId),
    threadId: event.threadId,
    sourceEvent: { seq: meta.seq, part: 0 },
    sourceSeqStart: meta.seq,
    sourceSeqEnd: meta.seq,
    messageSeq: meta.seq,
    createdAt: meta.createdAt,
    scope: event.scope,
    initiator: "user",
    senderThreadId: null,
    systemMessageKind: "unlabeled",
    systemMessageSubject: null,
    turnRequest: null,
    teamRequest: {
      intentId: event.intentId,
      clientMessageId: event.clientMessageId,
      teamId: event.teamId,
      teamRevision: event.teamRevision,
    },
    text: parsed.text,
    mentions: parsed.mentions,
    attachments: buildAttachments(parsed),
  };
}

function teamStatusPresentation(
  status: AgentTeamChatStatusEventData,
): Pick<EventProjectionOperationMessage, "title" | "status" | "detail"> {
  switch (status.phase) {
    case "preparing_environment":
      return { title: "Preparing team environment", status: "pending" };
    case "queued":
      return { title: "Team request queued", status: "pending" };
    case "starting":
      return { title: "Starting team", status: "pending" };
    case "running":
      return { title: "Team running", status: "pending" };
    case "stopping":
      return { title: "Stopping team", status: "pending" };
    case "failed":
      return { title: "Team request failed", status: "error" };
    case "cancelled":
      return { title: "Team request cancelled", status: "interrupted" };
    case "report_received":
      return {
        title: "Team report received",
        detail: `Raw status: ${status.rawStatus}\nVerification: ${status.verdict}`,
        ...(status.verdict === "pending"
          ? {}
          : {
              status:
                status.verdict === "rejected" || status.rawStatus === "failed"
                  ? "error"
                  : status.rawStatus === "interrupted"
                    ? "interrupted"
                    : "completed",
            }),
      };
  }
}

export function upsertTeamChatStatus(
  state: TeamChatProjectionState,
  event: Extract<ThreadEvent, { type: "system/team/status" }>,
  meta: EventMeta,
): void {
  const key = JSON.stringify([event.threadId, event.intentId]);
  const existing = state.teamStatusesByIntent.get(key);
  if (existing?.teamStatus && existing.teamStatus.revision >= event.revision)
    return;
  const { type: _type, threadId, scope, ...teamStatus } = event;
  const presentation = teamStatusPresentation(teamStatus);
  const incoming: EventProjectionOperationMessage = {
    kind: "operation",
    opType: "operation",
    id: messageId(threadId, "team-status", event.intentId),
    threadId,
    scope,
    sourceEvent: existing?.sourceEvent ?? { seq: meta.seq, part: 0 },
    sourceSeqStart: existing?.sourceSeqStart ?? meta.seq,
    sourceSeqEnd: meta.seq,
    startedAt: existing?.startedAt ?? meta.createdAt,
    createdAt: meta.createdAt,
    completedAt: presentation.status === "pending" ? null : meta.createdAt,
    ...presentation,
    teamStatus,
  };
  if (existing) {
    delete existing.status;
    delete existing.detail;
    Object.assign(existing, incoming);
  } else {
    state.teamStatusesByIntent.set(key, incoming);
    state.messages.push(incoming);
  }
}
