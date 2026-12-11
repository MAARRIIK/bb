import { describe, expect, it } from "vitest";
import { normalizeBbTimeline } from "../lib/timeline-model";
import type { TimelineResponse } from "../lib/bb-source";

describe("agent board current timeline pagination", () => {
  it("reports omitted history from olderCursor without legacy hasOlderRows", () => {
    const timeline: TimelineResponse = {
      rows: [], activeWorkflows: [], activeBackgroundCommands: [], maxSeq: 0,
      timelinePage: { olderCursor: { anchorId: "older", anchorSeq: 20 }, historySnapshot: "snapshot-a", olderRowsSourceSeqEnd: 20, returnedSegmentCount: 1 },
      contextBoundarySeq: null, completedTurnDisplay: "collapse", pendingSteers: [], extensionStates: {}, providerCommands: null, sessionOptions: null,
      tag: "tag-a", activePromptMode: null, activeThinking: null, modelFallback: null, pendingTodos: null,
    };
    expect(normalizeBbTimeline({ executionKey: "bb:thr_a", threadId: "thr_a", timeline, now: 1 }).truncated).toBe(true);
    timeline.timelinePage.olderCursor = null;
    expect(normalizeBbTimeline({ executionKey: "bb:thr_a", threadId: "thr_a", timeline, now: 1 }).truncated).toBe(false);
  });
});

