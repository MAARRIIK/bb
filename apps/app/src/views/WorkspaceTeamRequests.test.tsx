// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { agentTeamActivitySchema } from "@bb/domain";
import {
  RoleActivity,
  WorkspaceTeamMotion,
  routedTasks,
} from "./WorkspaceTeamMotion";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  useWorkspaceTeamRequests,
  WorkspaceTeamQueue,
  WorkspaceTeamRequestTab,
} from "./WorkspaceTeamRequests";
const state = vi.hoisted(() => ({
  threads: [
    {
      id: "origin",
      projectId: "project",
      displayTitle: "Origin",
      isHidden: false,
      isArchived: false,
    },
    {
      id: "foreign",
      projectId: "foreign-project",
      displayTitle: "Foreign",
      isHidden: false,
      isArchived: false,
    },
    {
      id: "hidden",
      projectId: "project",
      displayTitle: "Hidden",
      isHidden: true,
      isArchived: false,
    },
  ],
}));
vi.mock("@/lib/plugin-sidebar-hooks", () => ({
  useSidebarThreads: () => ({ status: "ready", threads: state.threads }),
}));
vi.mock("@/lib/sdk", () => ({
  sdk: {
    threads: { stop: vi.fn() },
    experimental_agentTeams: { activity: vi.fn(), destination: vi.fn() },
  },
}));
function response(generation = 0) {
  return agentTeamActivitySchema.parse({
    version: 1,
    request: {
      id: "request",
      teamId: "team",
      projectId: "project",
      originThreadId: "origin",
      status: "running",
      generation,
      definitionRevision: 3,
    },
    policy: {
      advisorActivation: "explicit-thread",
      memoryScope: "project",
      memoryProjectId: "project",
      globalMemory: "explicit-selection",
      advisorVerdict: "advice-only",
    },
    graph: null,
    items: [
      {
        task: {
          id: "task-a",
          parentTaskId: null,
          roleId: "role",
          status: "queued",
          generation: 0,
        },
        configuredRole: {
          id: "role",
          name: "Historical role",
          providerId: "provider",
          model: "model",
        },
        execution: null,
        input: null,
        native: null,
        result: null,
        decision: null,
        branch: null,
        generationCurrent: true,
        diagnostic: "queued",
      },
    ],
    nextCursor: null,
  });
}
function Harness({ tab }: { tab?: "tasks" | "exchange" }) {
  const view = useWorkspaceTeamRequests({ id: "team", projectId: "project" });
  if (tab) return <WorkspaceTeamRequestTab state={view} ru tab={tab} />;
  return <WorkspaceTeamQueue state={view} ru={false} />;
}
function show(tab?: "tasks" | "exchange") {
  const { wrapper } = createQueryClientTestHarness();
  return render(<Harness tab={tab} />, { wrapper });
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  state.threads = state.threads.length
    ? state.threads
    : [
        {
          id: "origin",
          projectId: "project",
          displayTitle: "Origin",
          isHidden: false,
          isArchived: false,
        },
      ];
});
it("reads only after explicit selection and never offers hidden or foreign project threads", async () => {
  vi.mocked(sdk.experimental_agentTeams.activity).mockResolvedValue(response());
  show();
  expect(sdk.experimental_agentTeams.activity).not.toHaveBeenCalled();
  expect(screen.queryByRole("option", { name: "Foreign" })).toBeNull();
  expect(screen.queryByRole("option", { name: "Hidden" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Team conversation"), {
    target: { value: "origin" },
  });
  await screen.findByText("task-a");
  expect(sdk.experimental_agentTeams.activity).toHaveBeenCalledExactlyOnceWith({
    threadId: "origin",
    limit: 100,
    signal: expect.any(AbortSignal),
  });
  expect(screen.getByText("Historical role")).toBeTruthy();
});
it.each(["tasks", "exchange"] as const)(
  "renders the persisted title in %s and uses the server timestamp",
  async (tab) => {
    const data = response();
    data.items[0]!.task.title = "Проверить состояния и ошибки";
    data.items[0]!.activityAt = Date.UTC(2026, 11, 9, 19, 40, 12);
    vi.mocked(sdk.experimental_agentTeams.activity).mockResolvedValue(data);
    show(tab);
    fireEvent.change(screen.getByLabelText("Диалог команды"), {
      target: { value: "origin" },
    });
    await screen.findByText(/Проверить состояния и ошибки/u);
    if (tab === "exchange")
      expect(document.querySelector("time")?.dateTime).toBe(
        "2026-12-09T19:40:12.000Z",
      );
    expect(sdk.experimental_agentTeams.activity).toHaveBeenCalledOnce();
  },
);
it.each(["teamId", "projectId", "originThreadId"] as const)(
  "withholds a response with a foreign %s",
  async (field) => {
    const data = response();
    vi.mocked(sdk.experimental_agentTeams.activity).mockResolvedValue({
      ...data,
      request: { ...data.request, [field]: "foreign" },
    });
    show();
    fireEvent.change(screen.getByLabelText("Team conversation"), {
      target: { value: "origin" },
    });
    await screen.findByText(
      "The latest conversation request belongs to another team.",
    );
    expect(screen.queryByText("task-a")).toBeNull();
  },
);
it("pins paging to the observed request/generation and withholds old rows after drift", async () => {
  vi.mocked(sdk.experimental_agentTeams.activity)
    .mockResolvedValueOnce({ ...response(), nextCursor: "cursor-1" })
    .mockResolvedValueOnce(response(1));
  show();
  fireEvent.change(screen.getByLabelText("Team conversation"), {
    target: { value: "origin" },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Show more" }));
  await screen.findByText("The request changed. Refresh from the start.");
  expect(sdk.experimental_agentTeams.activity).toHaveBeenLastCalledWith({
    threadId: "origin",
    requestId: "request",
    cursor: "cursor-1",
    limit: 100,
    signal: expect.any(AbortSignal),
  });
  expect(screen.queryByText("task-a")).toBeNull();
});
it("does not retarget a missing selected conversation or keep showing its cached queue", async () => {
  vi.mocked(sdk.experimental_agentTeams.activity).mockResolvedValue(response());
  const view = show();
  fireEvent.change(screen.getByLabelText("Team conversation"), {
    target: { value: "origin" },
  });
  await screen.findByText("task-a");
  await act(async () => {
    state.threads = [];
    view.rerender(<Harness />);
  });
  await waitFor(() => expect(screen.queryByText("task-a")).toBeNull());
  expect(
    screen.getByRole("option", { name: "Conversation unavailable" }),
  ).toBeTruthy();
  expect(sdk.experimental_agentTeams.activity).toHaveBeenCalledTimes(1);
});
it("animates only the exact current transition and drops old snapshots", () => {
  const page = response(2);
  page.graph = {
    id: "g",
    compilerVersion: null,
    graphVersion: 1,
    phase: "open",
    requestGeneration: 2,
    cancelEpoch: 0,
    nodes: [
      { id: "a", roleId: "source" },
      { id: "b", roleId: "role" },
    ],
    edges: [{ id: "e", fromNodeId: "a", toNodeId: "b", trigger: "success" }],
  };
  const item = page.items[0]!;
  expect(routedTasks(page, 3, "e", "role")).toHaveLength(0);
  item.decision = {
    id: "d",
    nodeId: "b",
    edgeId: "e",
    kind: "transition",
    sourceInputId: null,
    sourceResultId: null,
    sourceExecutionId: null,
    sourceTaskId: null,
    state: "accepted",
    capacityState: "ok",
  };
  item.diagnostic = "queued";
  expect(routedTasks(page, 3, "e", "role")).toHaveLength(1);
  item.decision.state = "cancel_pending";
  expect(routedTasks(page, 3, "e", "role")).toHaveLength(0);
  item.decision.state = "bound";
  expect(routedTasks(page, 3, "e", "role")).toHaveLength(1);
  expect(routedTasks(page, 4, "e", "role")).toHaveLength(0);
  expect(routedTasks(page, 3, "wrong", "role")).toHaveLength(0);
  item.generationCurrent = false;
  expect(routedTasks(page, 3, "e", "role")).toHaveLength(0);
});
it("exits only once on completion of the same active role task", () => {
  const page = response();
  const item = page.items[0]!;
  const card = () => (
    <RoleActivity page={{ ...page, items: [{ ...item }] }} roleId="role" />
  );
  const view = render(card());
  const node = view.container.querySelector("span")!;
  const animate = vi.fn();
  node.animate = animate;
  item.diagnostic = "native-running";
  view.rerender(card());
  expect(node.dataset.running).toBe("true");
  item.diagnostic = "settled";
  view.rerender(card());
  view.rerender(card());
  expect(node.dataset.running).toBe("false");
  expect(animate).toHaveBeenCalledOnce();
  expect(animate.mock.calls[0]?.[1]).toMatchObject({ duration: 300 });
});
it("moves packets along the directed path, freezes on pause and clears the tail", () => {
  const item = response().items[0]!;
  const svg = (paused = false) => (
    <svg>
      <WorkspaceTeamMotion
        routeLength={320}
        item={item}
        path="M320 0 L0 0"
        scale={1}
        paused={paused}
      />
    </svg>
  );
  const view = render(svg(true));
  const path = view.container.querySelector("path")!;
  path.getTotalLength = () => 320;
  path.getPointAtLength = (s) => ({ x: 320 - s, y: 0 }) as DOMPoint;
  let now = 0;
  const time = vi.spyOn(performance, "now").mockImplementation(() => now);
  let frame: FrameRequestCallback = () => {};
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    frame = fn;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  try {
    view.rerender(svg());
    frame((now = 500));
    const dot = view.container.querySelector("circle")!;
    expect(dot.getAttribute("cx")).toBe("240");
    view.rerender(svg(true));
    expect(dot.style.visibility).toBe("hidden");
    now = 2400;
    view.rerender(svg());
    expect(dot.getAttribute("cx")).toBe("240");
    frame((now = 2900));
    expect(dot.getAttribute("cx")).toBe("160");
    item.diagnostic = "settled";
    view.rerender(svg());
    frame((now = 3400));
    expect(dot.getAttribute("cx")).toBe("80");
    frame((now = 4900));
    expect(path.style.visibility).toBe("hidden");
    expect(
      [...view.container.querySelectorAll("circle")].every(
        (d) => d.style.visibility === "hidden",
      ),
    ).toBe(true);
  } finally {
    time.mockRestore();
    vi.unstubAllGlobals();
  }
});

function StopHarness() {
  const view = useWorkspaceTeamRequests({ id: "team", projectId: "project" });
  return (
    <>
      <WorkspaceTeamQueue state={view} ru={false} />
      <button disabled={!view.stopRequest} onClick={view.stopRequest}>
        Stop run
      </button>
      {view.stopFailed ? "Stop failed" : null}
    </>
  );
}
it.each(["matching", "foreign", "generation", "missing"] as const)(
  "checks the launch before stopping a %s request",
  async (scenario) => {
    const { wrapper } = createQueryClientTestHarness();
    vi.mocked(sdk.experimental_agentTeams.activity)
      .mockReset()
      .mockResolvedValue(response());
    vi.mocked(sdk.experimental_agentTeams.destination).mockResolvedValue({
      kind: "team-unconfigured",
      activeTeamLaunch:
        scenario === "missing"
          ? null
          : {
              launchId: "l",
              requestId: scenario === "foreign" ? "different" : "request",
              requestGeneration: scenario === "generation" ? 1 : 0,
              rootTaskId: "root",
              rootTaskGeneration: 0,
            },
    });
    render(<StopHarness />, { wrapper });
    const stop = screen.getByRole("button", { name: "Stop run" });
    expect(stop.hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText("Team conversation"), {
      target: { value: "origin" },
    });
    await waitFor(() => expect(stop.hasAttribute("disabled")).toBe(false));
    fireEvent.click(stop);
    if (scenario === "matching") {
      await waitFor(() =>
        expect(sdk.threads.stop).toHaveBeenCalledExactlyOnceWith({
          threadId: "origin",
          team: { launchId: "l", requestId: "request", requestGeneration: 0 },
        }),
      );
    } else {
      await screen.findByText("Stop failed");
      expect(sdk.threads.stop).not.toHaveBeenCalled();
    }
  },
);
