// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { agentTeamActivitySchema } from "@bb/domain";
import { ManagedTeamActivity } from "../../../../../plugins/agent-team/ManagedTeamActivity";
const mocks = vi.hoisted(() => ({
  sdk: { experimental_agentTeams: { activity: vi.fn() } },
  navigate: { toThread: vi.fn() },
}));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  useSdk: () => mocks.sdk,
  useBbNavigate: () => mocks.navigate,
  experimental_useInterfaceLanguage: () => "en",
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
function activity() {
  return agentTeamActivitySchema.parse({
    version: 1,
    request: {
      id: "request-a",
      teamId: "team",
      projectId: "project",
      originThreadId: "origin",
      status: "running",
      generation: 1,
      definitionRevision: 4,
    },
    policy: {
      advisorActivation: "explicit-thread",
      memoryScope: "project",
      memoryProjectId: "project",
      globalMemory: "explicit-selection",
      advisorVerdict: "advice-only",
    },
    graph: {
      id: "scope",
      compilerVersion: "controller-fanout-v1",
      graphVersion: 2,
      phase: "running",
      requestGeneration: 1,
      cancelEpoch: 0,
      nodes: [
        { id: "control", roleId: "chief" },
        { id: "stage", roleId: "worker" },
      ],
      edges: [
        {
          id: "dispatch",
          fromNodeId: "control",
          toNodeId: "stage",
          trigger: "dispatch",
        },
      ],
    },
    items: [
      {
        task: {
          id: "task-a",
          parentTaskId: "root",
          roleId: "worker",
          status: "running",
          generation: 2,
        },
        configuredRole: {
          id: "worker",
          name: "Builder",
          providerId: "codex",
          model: "configured-model",
        },
        execution: {
          id: "execution-a",
          attempt: 2,
          threadId: "worker-thread",
          taskGeneration: 2,
          requestGeneration: 1,
          stopRequestedAt: null,
          stopSettledAt: null,
          stopOutcome: null,
          runtimeStatus: "running",
          stopAckedAt: null,
        },
        input: {
          id: "input-a",
          queuedMessageId: "queued-a",
          kind: "initial",
          yieldRequested: false,
        },
        native: {
          originalRequestId: "native-request",
          requestId: "native-request",
          providerId: "codex",
          providerSessionId: "session-a",
          providerRunId: "actual-run-a",
          providerThreadId: "native-thread",
          dispatchExecutionId: "native-dispatch",
          dispatchState: "accepted",
          state: "running",
        },
        result: null,
        decision: {
          id: "decision",
          nodeId: "stage",
          kind: "controller-dispatch",
          edgeId: "dispatch",
          sourceInputId: "chief-input",
          sourceResultId: null,
          sourceExecutionId: "chief-execution",
          sourceTaskId: "root",
          state: "bound",
          capacityState: "held",
        },
        branch: null,
        generationCurrent: true,
        diagnostic: "native-running",
      },
    ],
    nextCursor: null,
  });
}
it("keeps attempts distinct, shows exact edge/run/source facts, and opens the corresponding execution", async () => {
  const data = activity(),
    row = data.items[0]!;
  data.items.push({
    ...row,
    execution: { ...row.execution!, id: "execution-old", attempt: 1 },
    input: { ...row.input!, id: "input-old" },
    native: null,
    generationCurrent: false,
    diagnostic: "stale-generation",
  });
  mocks.sdk.experimental_agentTeams.activity.mockResolvedValue(data);
  const { container } = render(<ManagedTeamActivity threadId="origin" />);
  await screen.findAllByText("Historical attempt");
  expect(container.querySelectorAll("[data-team-activity-key]")).toHaveLength(
    2,
  );
  expect(screen.getAllByText("Running").length).toBeGreaterThan(0);
  const first = container.querySelector<HTMLElement>(
    "[data-team-activity-key]",
  )!;
  fireEvent.click(within(first).getByText("Diagnostics"));
  expect(first.textContent).toContain("actual-run-a");
  expect(first.textContent).toContain("chief-execution");
  expect(first.textContent).toContain("control → stage");
  fireEvent.click(
    within(first).getByRole("button", { name: "Open execution" }),
  );
  expect(mocks.navigate.toThread).toHaveBeenCalledWith("worker-thread");
});
it("does not merge pages from a different request generation and can restart from the first page", async () => {
  const first = activity();
  first.nextCursor = "opaque-cursor";
  const changed = activity();
  changed.request.generation = 2;
  mocks.sdk.experimental_agentTeams.activity.mockImplementation(async (args) =>
    args.cursor ? changed : first,
  );
  render(<ManagedTeamActivity threadId="origin" />);
  fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Request changed",
  );
  expect(mocks.sdk.experimental_agentTeams.activity).toHaveBeenCalledWith(
    expect.objectContaining({
      threadId: "origin",
      requestId: "request-a",
      cursor: "opaque-cursor",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Refresh from start" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});
it("ignores a late response from the previous thread and aborts its read", async () => {
  let complete!: (value: ReturnType<typeof activity>) => void;
  const old = new Promise<ReturnType<typeof activity>>((done) => {
    complete = done;
  });
  let oldSignal: AbortSignal | undefined;
  mocks.sdk.experimental_agentTeams.activity.mockImplementation((args) => {
    if (args.threadId === "old") {
      oldSignal = args.signal;
      return old;
    }
    return Promise.resolve(null);
  });
  const { rerender } = render(<ManagedTeamActivity threadId="old" />);
  rerender(<ManagedTeamActivity threadId="new" />);
  expect(oldSignal?.aborted).toBe(true);
  await screen.findByText(
    "No accepted team requests in this conversation yet.",
  );
  await act(async () => {
    complete(activity());
  });
  expect(screen.queryByText("Builder · Attempt 2")).toBeNull();
});
it("keeps Stop ACK distinct from native settlement", async () => {
  const data = activity();
  data.items[0]!.diagnostic = "stopping-awaiting-terminal";
  data.items[0]!.execution!.stopAckedAt = 123;
  data.items[0]!.execution!.stopRequestedAt = 100;
  mocks.sdk.experimental_agentTeams.activity.mockResolvedValue(data);
  render(<ManagedTeamActivity threadId="origin" />);
  await screen.findAllByText("Stopping: awaiting terminal");
  expect(screen.queryByText("Execution settled")).toBeNull();
});
