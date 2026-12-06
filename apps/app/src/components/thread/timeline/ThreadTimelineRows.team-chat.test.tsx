// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  timelineGenericOperationSystemRowSchema,
  timelineUserConversationRowSchema,
  type TimelineRow,
} from "@bb/server-contract";
import {
  conversationRow,
  systemRow,
} from "@/test/fixtures/thread-timeline-rows";
import { resetPluginSlotStoreForTest } from "@/lib/plugin-slots";
import * as clipboard from "@/lib/clipboard";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

const teamRequest = {
  intentId: "team-intent-1",
  clientMessageId: "team-message-1",
  teamId: "project-team",
  teamRevision: 3,
};

function teamUserRow() {
  return timelineUserConversationRowSchema.parse({
    ...conversationRow({
      id: "team-user-message",
      threadId: "thr_team",
      role: "user",
      text: "Ask the project team to review this change.",
      sourceSeqStart: 7,
      sourceSeqEnd: 7,
    }),
    turnId: null,
    turnRequest: null,
    teamRequest,
  });
}

function reportRow(verdict: "pending" | "accepted") {
  return timelineGenericOperationSystemRowSchema.parse({
    ...systemRow({
      id: "team-report-status",
      threadId: "thr_team",
      sourceSeqStart: 8,
      sourceSeqEnd: 8,
      title: "Team report received",
      detail: `Raw status: succeeded\nVerification: ${verdict}`,
      status: verdict === "pending" ? null : "completed",
      completedAt: verdict === "pending" ? null : 8000,
    }),
    teamStatus: {
      intentId: teamRequest.intentId,
      clientMessageId: teamRequest.clientMessageId,
      requestId: "team-request-1",
      generation: 0,
      revision: verdict === "pending" ? 2 : 3,
      phase: "report_received",
      rootTaskId: "team-root-1",
      executionId: "team-execution-1",
      resultId: "team-result-1",
      rawStatus: "succeeded",
      verdict,
    },
  });
}

function tree(rows: TimelineRow[], onEditMessage = vi.fn()) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ThreadTimelineRows
          projectId="proj_team"
          threadId="thr_team"
          timelineRows={rows}
          initialExpanded={new Set(["team-report-status"])}
          onEditMessage={onEditMessage}
          threadRuntimeDisplayStatus="idle"
        />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
});

describe("team-origin timeline rendering", () => {
  it("renders a team user bubble with copy link and no native edit or steer action", async () => {
    const copy = vi
      .spyOn(clipboard, "copyToClipboardWithToast")
      .mockResolvedValue(true);
    const onEditMessage = vi.fn();
    render(tree([teamUserRow()], onEditMessage));
    expect(
      screen.getByText("Ask the project team to review this change."),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Edit message" })).toBeNull();
    expect(screen.queryByText(/^Steer(?: pending| failed)?$/)).toBeNull();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Message actions" }),
    );
    const link = screen.getByRole("menuitem", { name: "Copy link" });
    expect(screen.queryByRole("menuitem", { name: "Edit message" })).toBeNull();
    fireEvent.click(link);
    await waitFor(() =>
      expect(copy).toHaveBeenCalledWith(
        `${window.location.origin}/projects/proj_team/threads/thr_team#msg=7`,
        {
          successMessage: "Message link copied",
          errorMessage: "Failed to copy message link",
        },
      ),
    );
    expect(onEditMessage).not.toHaveBeenCalled();
  });

  it("keeps accepted native message editing available alongside the team bubble", () => {
    const onEditMessage = vi.fn();
    const native = conversationRow({
      id: "native-user-message",
      threadId: "thr_team",
      role: "user",
      text: "Earlier native request.",
      sourceSeqStart: 5,
      sourceSeqEnd: 5,
    });
    render(tree([native, teamUserRow()], onEditMessage));
    const buttons = screen.getAllByRole("button", { name: "Edit message" });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    expect(onEditMessage).toHaveBeenCalledWith({
      messageId: "native-user-message",
      expectedRequestSequence: 5,
      input: [{ type: "text", text: "Earlier native request.", mentions: [] }],
    });
  });

  it("does not give an unverified raw report the completed treatment", () => {
    const { container, rerender } = render(tree([reportRow("pending")]));
    expect(screen.getByText("Team report received")).not.toBeNull();
    expect(screen.getByText(/Verification: pending/)).not.toBeNull();
    const pending = container.querySelector(
      '[data-timeline-row-id="team-report-status"]',
    );
    expect(pending).not.toBeNull();
    expect(pending?.querySelector(".opacity-40")).toBeNull();
    expect(
      pending?.querySelector('[data-icon="Check"], [data-icon="CircleCheck"]'),
    ).toBeNull();
    rerender(tree([reportRow("accepted")]));
    expect(screen.getByText(/Verification: accepted/)).not.toBeNull();
    const accepted = container.querySelector(
      '[data-timeline-row-id="team-report-status"]',
    );
    expect(accepted?.querySelector(".opacity-40")).not.toBeNull();
  });
});
