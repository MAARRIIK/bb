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
  roleActivityStatus,
  WorkspaceTeamMotion,
  routedTasks,
} from "./WorkspaceTeamMotion";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  activityPollInterval,
  useWorkspaceTeamRequests,
  WorkspaceTeamQueue,
  WorkspaceTeamRequestTab,
} from "./WorkspaceTeamRequests";
vi.mock("@bb/shared-ui/hooks/use-media-query", async (original) => ({
  ...(await original<typeof import("@bb/shared-ui/hooks/use-media-query")>()),
  usePrefersReducedMotion: () => state.reduced,
}));
const state = vi.hoisted(() => ({
  reduced: false,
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
function Harness({
  initialRequest,
  tab,
  onNewTask,
  onRetry,
}: {
  initialRequest?: { threadId: string; requestId: string };
  tab?: "tasks" | "exchange";
  onRetry?: (draft: { title: string; roleId: string }) => void;
  onNewTask?: (mode: "task" | "message") => void;
}) {
  const view = useWorkspaceTeamRequests(
    { id: "team", projectId: "project" },
    initialRequest,
  );
  if (tab)
    return (
      <WorkspaceTeamRequestTab
        state={view}
        ru
        tab={tab}
        onNewTask={onNewTask}
        onRetry={onRetry}
      />
    );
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
it("opens the exact visible request selected through its team summary", async () => {
  vi.mocked(sdk.experimental_agentTeams.activity).mockResolvedValue(response());
  const { wrapper } = createQueryClientTestHarness();
  render(
    <Harness initialRequest={{ threadId: "origin", requestId: "request" }} />,
    { wrapper },
  );
  await screen.findByText("task-a");
  expect(sdk.experimental_agentTeams.activity).toHaveBeenCalledExactlyOnceWith({
    threadId: "origin",
    requestId: "request",
    limit: 100,
    signal: expect.any(AbortSignal),
  });
});
it.each(["hidden", "foreign", "missing"])(
  "ignores inaccessible conversation %s from a stale team summary",
  (threadId) => {
    const { wrapper } = createQueryClientTestHarness();
    render(<Harness initialRequest={{ threadId, requestId: "request" }} />, {
      wrapper,
    });
    expect(sdk.experimental_agentTeams.activity).not.toHaveBeenCalled();
  },
);
it("does not display another request from the same conversation", async () => {
  vi.mocked(sdk.experimental_agentTeams.activity).mockResolvedValue(response());
  const { wrapper } = createQueryClientTestHarness();
  render(
    <Harness initialRequest={{ threadId: "origin", requestId: "different" }} />,
    { wrapper },
  );
  await screen.findByRole("alert");
  expect(screen.queryByText("task-a")).toBeNull();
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
  expect(routedTasks(page, 3, "e", "role", "foreign")).toHaveLength(0);
  expect(
    routedTasks(
      { ...page, items: [{ ...item, decision: null }, item, item] },
      3,
      "e",
      "role",
      "source",
    ),
  ).toHaveLength(1);
  item.decision.state = "cancel_pending";
  expect(routedTasks(page, 3, "e", "role")).toHaveLength(0);
  item.decision.state = "bound";
  expect(routedTasks(page, 3, "e", "role")).toHaveLength(1);
  expect(routedTasks(page, 4, "e", "role")).toHaveLength(0);
  expect(routedTasks(page, 3, "wrong", "role")).toHaveLength(0);
  item.generationCurrent = false;
  expect(routedTasks(page, 3, "e", "role")).toHaveLength(0);
});
it("chooses role status by activity instead of task ID and skips stale visits", () => {
  const page = response();
  const first = page.items[0]!;
  first.task.status = "completed";
  first.diagnostic = "settled";
  first.activityAt = 50;
  const active = {
    ...first,
    task: { ...first.task, id: "task-b", status: "running" },
    diagnostic: "native-running" as const,
    activityAt: 30,
  };
  page.items.push(active);
  expect(roleActivityStatus(page, "role")).toBe("running");
  page.request.status = "paused";
  expect(roleActivityStatus(page, "role")).toBe("paused");
  page.items.reverse();
  expect(roleActivityStatus(page, "role")).toBe("paused");
  active.branch = {
    id: 1,
    epoch: 1,
    phase: "closed",
    visitPhase: "closed",
    current: false,
  };
  expect(roleActivityStatus(page, "role")).toBe("completed");
  active.branch = null;
  active.generationCurrent = false;
  expect(roleActivityStatus(page, "role")).toBe("completed");
  const failed = {
    ...first,
    task: { ...first.task, id: "task-c", status: "failed" },
    diagnostic: "failed" as const,
    activityAt: 55,
  };
  page.items.push(failed);
  expect(roleActivityStatus(page, "role")).toBe("failed");
  first.activityAt = 60;
  expect(roleActivityStatus(page, "role")).toBe("completed");
  expect(roleActivityStatus(page, "other")).toBe("waiting");
  expect(roleActivityStatus(null, "role")).toBeNull();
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
  view.rerender(card());
  expect(animate).toHaveBeenCalledOnce();
  expect(animate.mock.calls[0]?.[1]).toMatchObject({ duration: 200 });
  animate.mockClear();
  item.diagnostic = "settled";
  view.rerender(card());
  view.rerender(card());
  expect(node.dataset.running).toBe("false");
  expect(animate).toHaveBeenCalledOnce();
  expect(animate.mock.calls[0]?.[1]).toMatchObject({ duration: 300 });
});
it("fades the last demo role even when the cycle returns to idle", () => {
  const task = { node: "a", role: "role", attempt: 1, trail: [] };
  const card = (done: boolean) => (
    <RoleActivity
      page={null}
      roleId="role"
      demo={{
        key: "team",
        round: 1,
        limited: false,
        mode: done ? "idle" : "manual",
        tasks: [{ ...task, status: done ? "completed" : "awaiting_review" }],
      }}
    />
  );
  const view = render(card(false));
  const animate = vi.fn();
  view.container.querySelector("span")!.animate = animate;
  view.rerender(card(true));
  view.rerender(card(true));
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

it("keeps a static active route in reduced motion and never replays a finished route on preference changes", () => {
  const item = response().items[0]!;
  item.diagnostic = "native-running";
  const svg = (paused = false, scale = 1) => (
    <svg>
      <WorkspaceTeamMotion
        routeLength={320}
        item={item}
        path="M0 0 L320 0"
        scale={scale}
        paused={paused}
      />
    </svg>
  );
  const view = render(svg(true));
  const path = view.container.querySelector("path")!;
  path.getTotalLength = () => 320;
  path.getPointAtLength = (x) => ({ x, y: 0 }) as DOMPoint;
  const dot = view.container.querySelector("circle")!;
  const cancel = vi.fn();
  path.getAnimations = () => [{ cancel } as unknown as Animation];
  const time = vi.spyOn(performance, "now").mockReturnValue(0);
  let frame: FrameRequestCallback = () => {};
  const request = vi.fn((fn: FrameRequestCallback) => {
    frame = fn;
    return 1;
  });
  vi.stubGlobal("requestAnimationFrame", request);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  try {
    view.rerender(svg());
    frame(500);
    expect(dot.getAttribute("cx")).toBe("80");
    view.rerender(svg(false, 0.5));
    expect(dot.getAttribute("r")).toBe("5.4");
    expect(dot.getAttribute("cx")).toBe("80");
    state.reduced = true;
    request.mockClear();
    view.rerender(svg());
    expect(path.style.strokeDasharray).toBe("1 1");
    expect(dot.style.visibility).toBe("hidden");
    expect(request).not.toHaveBeenCalled();
    item.diagnostic = "settled";
    view.rerender(svg());
    state.reduced = false;
    view.rerender(svg());
    expect(path.style.visibility).toBe("hidden");
    expect(request).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalled();
  } finally {
    state.reduced = false;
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

it("observes paused and paginated requests without polling terminal snapshots", () => {
  expect(activityPollInterval("paused", 1)).toBe(3000);
  expect(activityPollInterval("running", 1)).toBe(1500);
  expect(activityPollInterval("running", 3)).toBe(4500);
  expect(activityPollInterval("cancelled", 1)).toBe(false);
  expect(activityPollInterval("completed", 1)).toBe(false);
});

it("groups current tasks by stage and keeps the latest attempt across filters", async () => {
  const page = response();
  const base = page.items[0]!;
  const running = (attempt: number) => ({
    ...base,
    task: {
      ...base.task,
      id: "task-b",
      title: "In progress",
      status: "running",
    },
    execution: {
      id: "run-" + attempt,
      attempt,
      taskGeneration: 0,
      requestGeneration: 0,
      threadId: "worker",
      stopRequestedAt: null,
      stopSettledAt: null,
      stopOutcome: null,
      runtimeStatus: "running",
      stopAckedAt: null,
    },
  });
  page.items = [
    running(2),
    {
      ...base,
      task: {
        ...base.task,
        id: "task-c",
        title: "Finished",
        status: "completed",
      },
    },
    running(1),
    {
      ...base,
      task: { ...base.task, id: "task-stale" },
      generationCurrent: false,
    },
    base,
  ];
  vi.mocked(sdk.experimental_agentTeams.activity).mockResolvedValue(page);
  show();
  fireEvent.change(screen.getByLabelText("Team conversation"), {
    target: { value: "origin" },
  });
  await screen.findByRole("button", { name: "All 3" });
  expect(
    [...document.querySelectorAll(".workspace-queue-section h3")].map(
      (node) => node.textContent,
    ),
  ).toEqual(["queued · 1", "running · 1", "completed · 1"]);
  expect(screen.queryByText("task-stale")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Running 1" }));
  expect(screen.getByText(/Historical role · attempt 2/u)).toBeTruthy();
  expect(screen.queryByText("task-a")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Queued 1" }));
  expect(screen.getByText("task-a")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Done 1" }));
  expect(screen.queryByText("task-a")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Finished/u }));
  await screen.findByRole("heading", { name: "Finished" });
  expect(screen.getByText("task-c")).toBeTruthy();
  fireEvent.click(screen.getByText("Close"));
  expect(screen.queryByRole("heading", { name: "Finished" })).toBeNull();
});

it("opens task details from the table for the displayed request and revision", async () => {
  const data = response();
  data.items[0]!.task.title = "Разобрать изменения";
  vi.mocked(sdk.experimental_agentTeams.activity).mockResolvedValue(data);
  show("tasks");
  fireEvent.change(screen.getByLabelText("Диалог команды"), {
    target: { value: "origin" },
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Открыть задачу task-a" }),
  );
  await screen.findByRole("heading", { name: "Разобрать изменения" });
  for (const value of ["task-a", "request", "r3", "в очереди"]) {
    expect(document.querySelector("dl")?.textContent).toContain(value);
  }
  fireEvent.click(screen.getByText("Закрыть"));
  expect(
    screen.queryByRole("heading", { name: "Разобрать изменения" }),
  ).toBeNull();
});

it.each([
  ["tasks", "В запросе пока нет задач."],
  ["exchange", "В запросе пока нет событий."],
] as const)(
  "shows an explicit empty %s list without invented entries",
  async (tab, label) => {
    vi.mocked(sdk.experimental_agentTeams.activity).mockResolvedValue({
      ...response(),
      items: [],
    });
    show(tab);
    fireEvent.change(screen.getByLabelText("Диалог команды"), {
      target: { value: "origin" },
    });
    await screen.findByText(label);
    expect(screen.queryByText("task-a")).toBeNull();
  },
);

it("sorts exchange by server time and shows only actual transfers", async () => {
  const data = response();
  const source = data.items[0]!;
  source.activityAt = 0;
  source.task.title = "Источник";
  data.items.push(
    {
      ...source,
      task: {
        ...source.task,
        id: "task-b",
        roleId: "other",
        title: "Получатель",
      },
      configuredRole: null,
      activityAt: 1000,
      decision: {
        id: "transfer",
        kind: "transition",
        nodeId: null,
        edgeId: null,
        sourceInputId: null,
        sourceExecutionId: null,
        sourceResultId: null,
        sourceTaskId: source.task.id,
        state: "accepted",
        capacityState: "ok",
      },
    },
    {
      ...source,
      task: {
        ...source.task,
        id: "task-c",
        parentTaskId: source.task.id,
        title: "Без времени",
      },
      activityAt: null,
    },
  );
  vi.mocked(sdk.experimental_agentTeams.activity).mockResolvedValue(data);
  show("exchange");
  fireEvent.change(screen.getByLabelText("Диалог команды"), {
    target: { value: "origin" },
  });
  await screen.findByText(/Получатель/u);
  const rows = screen.getAllByRole("article");
  expect(rows.map((row) => row.querySelector("time")?.dateTime)).toEqual([
    "1970-01-01T00:00:01.000Z",
    "1970-01-01T00:00:00.000Z",
    undefined,
  ]);
  expect(rows[0]?.textContent).toMatch(/Historical role →\s*other/u);
  expect(rows[2]?.textContent).not.toContain("→");
});

it("rejects a page for another revision of the same request", async () => {
  const data = response();
  vi.mocked(sdk.experimental_agentTeams.activity)
    .mockResolvedValueOnce({ ...data, nextCursor: "c" })
    .mockResolvedValueOnce({
      ...data,
      request: { ...data.request, definitionRevision: 4 },
    });
  show();
  fireEvent.change(screen.getByLabelText("Team conversation"), {
    target: { value: "origin" },
  });
  fireEvent.click(await screen.findByText("Show more"));
  await screen.findByText("The request changed. Refresh from the start.");
  expect(screen.queryByText("task-a")).toBeNull();
});

it("opens the matching compose mode without reading an unselected conversation", () => {
  const { wrapper } = createQueryClientTestHarness();
  const open = vi.fn();
  const view = render(<Harness tab="exchange" onNewTask={open} />, { wrapper });
  fireEvent.click(screen.getByRole("button", { name: "Написать роли" }));
  expect(open).toHaveBeenCalledExactlyOnceWith("message");
  view.rerender(<Harness tab="tasks" onNewTask={open} />);
  fireEvent.click(screen.getByRole("button", { name: "＋ Задача" }));
  expect(open).toHaveBeenLastCalledWith("task");
  expect(sdk.experimental_agentTeams.activity).not.toHaveBeenCalled();
});

it("shows a graph direction only for a matching target in the current request generation", async () => {
  const data = response();
  const item = data.items[0]!;
  data.graph = {
    id: "graph",
    compilerVersion: null,
    graphVersion: 1,
    phase: "open",
    requestGeneration: 0,
    cancelEpoch: 0,
    nodes: [
      { id: "a", roleId: "coordinator" },
      { id: "b", roleId: "role" },
    ],
    edges: [{ id: "e", fromNodeId: "a", toNodeId: "b", trigger: "dispatch" }],
  };
  item.decision = {
    id: "dispatch",
    nodeId: "b",
    edgeId: "e",
    kind: "transition",
    sourceInputId: null,
    sourceResultId: null,
    sourceExecutionId: null,
    sourceTaskId: null,
    state: "bound",
    capacityState: "ok",
  };
  data.items.push(
    {
      ...item,
      task: { ...item.task, id: "wrong-node" },
      decision: { ...item.decision, nodeId: "c" },
    },
    ...[
      { edgeId: null },
      { edgeId: "missing" },
      { state: "rejected" },
      { nodeId: "wrong" },
      { state: "bound" },
    ].map((patch, i) => ({
      ...item,
      task: { ...item.task, id: "invalid-" + i },
      decision: { ...item.decision!, sourceTaskId: "source", ...patch },
      generationCurrent: i !== 4,
    })),
  );
  vi.mocked(sdk.experimental_agentTeams.activity).mockResolvedValue(data);
  show("exchange");
  fireEvent.change(screen.getByLabelText("Диалог команды"), {
    target: { value: "origin" },
  });
  await screen.findByText("coordinator →");
  expect(screen.getAllByText("Маршрут не подтверждён")).toHaveLength(6);
  expect(
    screen
      .getAllByRole("article")
      .filter((row) => row.textContent?.includes("→")),
  ).toHaveLength(1);
});

it("keeps a zero-count filter empty until another state is selected", async () => {
  vi.mocked(sdk.experimental_agentTeams.activity).mockResolvedValue(response());
  show();
  fireEvent.change(screen.getByLabelText("Team conversation"), {
    target: { value: "origin" },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Done 0" }));
  expect(screen.getByText("No tasks in this state.")).toBeTruthy();
  expect(screen.queryByText("task-a")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "All 1" }));
  expect(screen.getByText("task-a")).toBeTruthy();
});

it("offers a failed task as a new draft without replaying the run", async () => {
  const page = response();
  page.request.status = "failed";
  page.items[0]!.task.status = "failed";
  page.items[0]!.task.title = "Review";
  vi.mocked(sdk.experimental_agentTeams.activity)
    .mockReset()
    .mockResolvedValue(page);
  const { wrapper } = createQueryClientTestHarness();
  const onRetry = vi.fn();
  render(
    <Harness
      tab="tasks"
      initialRequest={{ threadId: "origin", requestId: "request" }}
      onRetry={onRetry}
    />,
    { wrapper },
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Повторить как новую" }),
  );
  expect(onRetry).toHaveBeenCalledWith({ title: "Review", roleId: "role" });
});
