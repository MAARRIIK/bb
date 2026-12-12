// @vitest-environment jsdom
import { writeFileSync } from "node:fs";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { agentTeamDefinitionSchema } from "@bb/domain";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { createControllerTeamGraph } from "@/components/settings/project-team-graph-draft";
import { demoTransition, finished } from "./WorkspaceTeamDemo";
import { WorkspaceTeamBuilder } from "./WorkspaceTeamBuilder";
import { sdk } from "@/lib/sdk";
vi.mock("@/lib/sdk", () => ({
  sdk: {
    plugins: { callRpc: vi.fn() },
    experimental_agentTeams: { activity: vi.fn(), save: vi.fn() },
  },
}));
vi.mock("@/lib/ui-preferences/synced-preference-atom", async () => {
  const { atom } = await import("jotai");
  return { createSyncedPreferenceAtom: () => atom([]) };
});
vi.mock("@/lib/plugin-sidebar-hooks", () => ({
  useSidebarThreads: () => ({ status: "ready", threads: [] }),
}));
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemProviders: () => ({ data: [] }),
}));
const viewportSize = { width: 955, height: 666.203125 };
vi.mock("@bb/shared-ui/lib/shared-resize-observer", () => ({
  observeSharedResize: (
    _element: HTMLElement,
    options: { write: (size: { width: number; height: number }) => void },
  ) => {
    options.write({ ...viewportSize });
    return () => {};
  },
}));
afterEach(cleanup);
const names = [
  "Оркестратор",
  "Разработчик",
  "Исследователь",
  "Тестировщик",
  "DevOps",
  "Ревьюер",
];
const base = agentTeamDefinitionSchema.parse({
  id: "design-proof-team",
  projectId: "design-proof-project",
  name: "Разработка продукта",
  revision: 1,
  entryRoleId: "role-0",
  instructions: { rules: "", revision: 0 },
  limits: { maxConcurrentExecutions: 3, maxTasks: 12, maxDepth: 3 },
  roles: names.map((name, index) => ({
    id: "role-" + index,
    name,
    kind: index === 0 ? "orchestrator" : "worker",
    providerId: "codex",
    model: "gpt-6.1-sol",
    reasoningLevel: "medium",
    permissionMode: "accept-edits",
    accountBindingId: null,
    instructions: { systemPrompt: "", rules: "", revision: 0 },
    delegation: {
      enabled: false,
      allowedRoleIds: [],
      maxChildren: 0,
      maxConcurrentChildren: 0,
    },
  })),
  edges: [],
});
const team = agentTeamDefinitionSchema.parse({
  ...base,
  execution: createControllerTeamGraph(base),
});
it("fits the entire graph even below the manual zoom floor without moving nodes", () => {
  const { wrapper } = createQueryClientTestHarness();
  const original = viewportSize.width;
  try {
    viewportSize.width = 190;
    const { container } = render(
      <WorkspaceTeamBuilder
        team={base}
        projectName="Project"
        ru
        onBack={vi.fn()}
        onEdit={vi.fn()}
      />,
      { wrapper },
    );
    const first = container.querySelector<HTMLElement>(
      '[data-entry-role="true"]',
    )!;
    expect(first.style.left).toBe("359px");
    expect(screen.getByText("21% · авто")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Уменьшить" }));
    expect(screen.getByText("35%")).toBeTruthy();
    const plus = screen.getByRole("button", { name: "Увеличить" });
    for (let i = 0; i < 13; i++) fireEvent.click(plus);
    expect(screen.getByText("150%")).toBeTruthy();
    const expand = screen.getByRole("button", {
      name: "Развернуть конструктор",
    });
    fireEvent.click(expand);
    expect(expand.getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(expand, { key: "Escape" });
    expect(expand.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByText("Авто"));
    expect(screen.getByText("21% · авто")).toBeTruthy();
    expect(first.style.left).toBe("359px");
  } finally {
    viewportSize.width = original;
  }
});
it("saves outcome on drop without opening a dialog", async () => {
  const { wrapper } = createQueryClientTestHarness();
  render(
    <WorkspaceTeamBuilder
      team={base}
      projectName="Project"
      ru
      onBack={vi.fn()}
      onEdit={vi.fn()}
    />,
    { wrapper },
  );
  expect(screen.getByText("Делегирование отключено")).toBeTruthy();
  vi.mocked(sdk.experimental_agentTeams.save).mockRejectedValueOnce(
    new Error("Revision changed"),
  );
  const output = screen.getByRole("button", {
    name: "Связать роль Оркестратор",
  });
  const target = screen.getByRole("button", { name: "Вход роли Разработчик" });
  const oldPoint = document.elementFromPoint;
  vi.stubGlobal(
    "PointerEvent",
    class extends MouseEvent {
      pointerId = 1;
    },
  );
  output.setPointerCapture = vi.fn();
  document.elementFromPoint = vi.fn(() => target);
  try {
    fireEvent.pointerDown(output, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(output, { clientX: 240, clientY: 300 });
    expect(document.querySelector("[data-team-link-preview]")).not.toBeNull();
    fireEvent.pointerUp(output, { clientX: 240, clientY: 300 });
    await screen.findByRole("alert");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sdk.experimental_agentTeams.save).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRevision: 1,
        definition: expect.objectContaining({
          roles: base.roles,
          limits: base.limits,
          edges: [
            expect.objectContaining({
              fromRoleId: "role-0",
              toRoleId: "role-1",
              trigger: "success",
            }),
          ],
        }),
      }),
    );
  } finally {
    vi.unstubAllGlobals();
    document.elementFromPoint = oldPoint;
  }
});
it("provides keyboard connections and cancels link selection without changing the saved team", async () => {
  const { wrapper } = createQueryClientTestHarness();
  vi.mocked(sdk.experimental_agentTeams.save).mockRejectedValueOnce(
    new Error("Revision changed"),
  );
  const edit = vi.fn();
  const view = render(
    <WorkspaceTeamBuilder
      team={team}
      projectName="nvp-infra-ctl"
      ru
      onBack={vi.fn()}
      onEdit={edit}
    />,
    { wrapper },
  );
  writeFileSync(
    "/tmp/ai-ide-team-builder-proof.fragment.html",
    view.container.innerHTML,
  );
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Связать роль Разработчик" }),
  );
  await screen.findByText("Выберите вход другой роли. Escape — отменить.");
  fireEvent.keyDown(
    screen.getByRole("button", { name: "Связать роль Разработчик" }),
    { key: "Escape" },
  );
  expect(
    screen.queryByText("Выберите вход другой роли. Escape — отменить."),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Связать роль Разработчик" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Вход роли Ревьюер" }));
  await screen.findByRole("alert");
  expect(screen.queryByRole("combobox", { name: "От роли" })).toBeNull();
  expect(edit).not.toHaveBeenCalled();
});

it("selects an outcome inline and edits the current revision without touching authority", async () => {
  const { wrapper } = createQueryClientTestHarness();
  const withEdge = agentTeamDefinitionSchema.parse({
    ...base,
    edges: [
      {
        id: "edge",
        fromRoleId: "role-0",
        toRoleId: "role-1",
        trigger: "success",
      },
    ],
  });
  vi.mocked(sdk.experimental_agentTeams.save)
    .mockClear()
    .mockResolvedValueOnce(withEdge);
  render(
    <WorkspaceTeamBuilder
      team={withEdge}
      projectName="Project"
      ru
      onBack={vi.fn()}
      onEdit={vi.fn()}
    />,
    { wrapper },
  );
  expect(screen.getByText("Нет пути к роли «Исследователь»")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Связь Оркестратор → Разработчик" }),
  );
  expect(screen.getByRole("button", { name: "Начало" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Конец" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Изгиб" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "При ошибке" }));
  await vi.waitFor(() =>
    expect(sdk.experimental_agentTeams.save).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRevision: 1,
        definition: expect.objectContaining({
          revision: 2,
          limits: base.limits,
          roles: base.roles,
          edges: [expect.objectContaining({ id: "edge", trigger: "failure" })],
        }),
      }),
    ),
  );
});

it("projects the drag preview to the right boundary even over the header", () => {
  const { wrapper } = createQueryClientTestHarness();
  const view = render(
    <WorkspaceTeamBuilder
      team={base}
      projectName="P"
      ru
      onBack={vi.fn()}
      onEdit={vi.fn()}
    />,
    { wrapper },
  );
  const header = screen.getByLabelText("Переместить роль Оркестратор");
  const card = header.closest("article")!;
  card.setPointerCapture = vi.fn();
  vi.spyOn(card, "getBoundingClientRect").mockReturnValue(
    new DOMRect(359, 44, 190, 160),
  );
  vi.stubGlobal("PointerEvent", MouseEvent);
  try {
    fireEvent.pointerDown(header, { button: 0, clientX: 548, clientY: 86 });
    fireEvent.pointerMove(card, { clientX: 602, clientY: 132 });
    expect(
      view.container
        .querySelector("[data-team-link-preview]")
        ?.getAttribute("d"),
    ).toMatch(/^M 550 86 /);
    fireEvent.keyDown(header, { key: "Escape" });
    expect(view.container.querySelector("[data-team-link-preview]")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  [
    422,
    46.203125,
    467,
    -3.796875,
    "M 422 43 L 422 10 Q 422 4 428 4 L 463.102 4 Q 467 4 467 0.101 L 467 -3.797",
  ],
  [
    547,
    150.203125,
    617,
    175.203125,
    "M 550 150.203 L 611 150.203 Q 617 150.203 617 156.203 L 617 175.203",
  ],
  [
    495,
    202.203125,
    450,
    262.203125,
    "M 495 205 L 495 210.5 Q 495 216 489.5 216 L 462 216 Q 456 216 456 222 L 456 256.703 Q 456 262.203 450.5 262.203 L 445 262.203",
  ],
  [
    361,
    110.203125,
    291,
    80.203125,
    "M 358 110.203 L 297 110.203 Q 291 110.203 291 104.203 L 291 80.203",
  ],
] as const)("matches preview from %s,%s", (x, y, tx, ty, path) => {
  const { wrapper } = createQueryClientTestHarness();
  const view = render(
    <WorkspaceTeamBuilder
      team={base}
      projectName="P"
      ru
      onBack={vi.fn()}
      onEdit={vi.fn()}
    />,
    { wrapper },
  );
  const card = view.container.querySelector("article")!;
  card.setPointerCapture = vi.fn();
  vi.spyOn(card, "getBoundingClientRect").mockReturnValue(
    new DOMRect(359, 44, 190, 160),
  );
  vi.stubGlobal("PointerEvent", MouseEvent);
  try {
    fireEvent.pointerDown(card, { button: 0, clientX: x, clientY: y });
    fireEvent.pointerMove(card, { clientX: tx, clientY: ty });
    expect(
      view.container
        .querySelector("[data-team-link-preview]")
        ?.getAttribute("d"),
    ).toBe(path);
    expect(document.activeElement).toBe(
      card.closest(".workspace-team-builder"),
    );
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(view.container.querySelector("[data-team-link-preview]")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
const sides = ["left", "right", "top", "bottom"] as const;
function at(box: DOMRect, side: (typeof sides)[number], offset: number) {
  return {
    clientX:
      side === "left"
        ? box.left
        : side === "right"
          ? box.right
          : box.left + box.width * offset,
    clientY:
      side === "top"
        ? box.top
        : side === "bottom"
          ? box.bottom
          : box.top + box.height * offset,
  };
}
for (const reverse of [false, true])
  for (const start of sides)
    for (const end of sides)
      it((reverse ? "B→A " : "A→B ") + start + " to " + end, async () => {
        const { wrapper } = createQueryClientTestHarness();
        const props = {
          projectName: "P",
          ru: true,
          onBack: vi.fn(),
          onEdit: vi.fn(),
        };
        const view = render(<WorkspaceTeamBuilder team={base} {...props} />, {
          wrapper,
        });
        const cards = Array.from(view.container.querySelectorAll("article"));
        const a = cards[reverse ? 1 : 0]!,
          b = cards[reverse ? 0 : 1]!;
        const rect = (el: HTMLElement) =>
          new DOMRect(
            parseFloat(el.style.left),
            parseFloat(el.style.top),
            190,
            160,
          );
        const from = at(rect(a), start, 0.3),
          to = at(rect(b), end, 0.7);
        vi.spyOn(a, "getBoundingClientRect").mockReturnValue(rect(a));
        const prev = document.elementFromPoint;
        a.setPointerCapture = vi.fn();
        vi.stubGlobal(
          "PointerEvent",
          class extends MouseEvent {
            pointerId = 1;
          },
        );
        document.elementFromPoint = vi.fn(() => b);
        const save = vi
          .mocked(sdk.experimental_agentTeams.save)
          .mockClear()
          .mockImplementation(async (args) => args.definition);
        try {
          fireEvent.pointerDown(a, { button: 0, ...from });
          fireEvent.pointerMove(a, to);
          const preview = view.container
            .querySelector("[data-team-link-preview]")
            ?.getAttribute("d");
          expect(preview).toBeTruthy();
          fireEvent.pointerUp(a, to);
          await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
          const next = save.mock.calls[0]![0].definition;
          expect(next.edges[0]).toMatchObject({
            fromRoleId: a.dataset.teamRoleId,
            toRoleId: b.dataset.teamRoleId,
            trigger: "success",
          });
          view.rerender(<WorkspaceTeamBuilder team={next} {...props} />);
          await screen.findByRole("button", { name: "Удалить связь" });
          const path = view.container
            .querySelector(".workspace-graph-link-hit")
            ?.getAttribute("d");
          expect(path).toBe(preview);
          const border = (p: typeof from, s: typeof start) =>
            [
              p.clientX + Number(s === "right") - Number(s === "left"),
              p.clientY + Number(s === "bottom") - Number(s === "top"),
            ].join(" ");
          expect(path?.startsWith("M " + border(from, start) + " ")).toBe(true);
          expect(path?.endsWith(" " + border(to, end))).toBe(true);
          expect(screen.queryByRole("dialog")).toBeNull();
        } finally {
          document.elementFromPoint = prev;
          vi.unstubAllGlobals();
        }
      });
it("retains moved anchors and a bend across remount, changes trigger and resets the bend", async () => {
  const { wrapper } = createQueryClientTestHarness();
  const props = {
    projectName: "P",
    ru: true,
    onBack: vi.fn(),
    onEdit: vi.fn(),
  };
  let current = agentTeamDefinitionSchema.parse({
    ...base,
    edges: [
      {
        id: "edge-1",
        fromRoleId: "role-0",
        toRoleId: "role-1",
        trigger: "success",
      },
    ],
  });
  const renderTeam = () => <WorkspaceTeamBuilder team={current} {...props} />;
  const view = render(renderTeam(), { wrapper });
  const hit = () => view.container.querySelector(".workspace-graph-link-hit")!;
  const path = () => hit().getAttribute("d");
  const move = (name: string, x: number, y: number) => {
    const button = screen.getByRole("button", { name });
    button.setPointerCapture = vi.fn();
    fireEvent.pointerDown(button, {
      button: 0,
      clientX: parseFloat(button.style.left),
      clientY: parseFloat(button.style.top),
    });
    fireEvent.pointerMove(button, { clientX: x, clientY: y });
    fireEvent.pointerUp(button, { clientX: x, clientY: y });
  };
  const save = vi
    .mocked(sdk.experimental_agentTeams.save)
    .mockClear()
    .mockImplementation(async (args) => args.definition);
  const prev = document.elementFromPoint;
  document.elementFromPoint = vi.fn(() => null);
  vi.stubGlobal(
    "PointerEvent",
    class extends MouseEvent {
      pointerId = 1;
    },
  );
  try {
    fireEvent.click(hit());
    move("Начало", 359, 115);
    move("Конец", 147, 224);
    const auto = path();
    expect(auto).toMatch(/^M 358 115 .*147 223$/);
    move("Изгиб", 285, 157);
    const manual = path();
    expect(manual).not.toBe(auto);
    expect(save).not.toHaveBeenCalled();
    view.rerender(<div />);
    view.rerender(renderTeam());
    expect(path()).toBe(manual);
    fireEvent.click(hit());
    fireEvent.keyDown(screen.getByRole("button", { name: "Изгиб" }), {
      key: "ArrowDown",
    });
    expect(path()).not.toBe(manual);
    fireEvent.keyDown(screen.getByRole("button", { name: "Изгиб" }), {
      key: "Delete",
    });
    expect(path()).toBe(auto);
    fireEvent.click(screen.getByRole("button", { name: "При ошибке" }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    current = save.mock.calls[0]![0].definition;
    expect(current.edges[0]?.trigger).toBe("failure");
    view.rerender(renderTeam());
    expect(path()).toBe(auto);
  } finally {
    document.elementFromPoint = prev;
    vi.unstubAllGlobals();
  }
});

it.each([true, false])(
  "retains a failed edit and retries only on a compatible revision (%s)",
  async (conflict) => {
    const { wrapper } = createQueryClientTestHarness();
    const withEdge = agentTeamDefinitionSchema.parse({
      ...base,
      edges: [
        {
          id: "edge",
          fromRoleId: "role-0",
          toRoleId: "role-1",
          trigger: "success",
        },
      ],
    });
    const next = {
      ...withEdge,
      name: "Updated",
      revision: 2,
      edges: conflict ? [] : withEdge.edges,
    };
    const save = vi
      .mocked(sdk.experimental_agentTeams.save)
      .mockReset()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(next);
    const builder = (data: typeof withEdge) => (
      <WorkspaceTeamBuilder
        team={data}
        projectName="P"
        ru
        onBack={vi.fn()}
        onEdit={vi.fn()}
      />
    );
    const view = render(builder(withEdge), { wrapper });
    fireEvent.click(
      screen.getByRole("button", { name: "Связь Оркестратор → Разработчик" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "При ошибке" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Оркестратор → Разработчик · при ошибке",
    );
    expect(
      screen
        .getByRole("button", { name: "После успеха" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    view.rerender(builder(next));
    expect(save).toHaveBeenCalledOnce();
    if (conflict) {
      expect(
        screen.queryByRole("button", { name: "Повторить сохранение" }),
      ).toBeNull();
      expect(screen.getByRole("alert").textContent).toContain("Граф изменился");
      return;
    }
    fireEvent.click(
      screen.getByRole("button", { name: "Повторить сохранение" }),
    );
    await vi.waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({
          expectedRevision: 2,
          definition: expect.objectContaining({
            name: "Updated",
            revision: 3,
            edges: [expect.objectContaining({ trigger: "failure" })],
          }),
        }),
      ),
    );
  },
);

it("opens only the concurrency picker, closes without writing and saves just the cap", async () => {
  const { wrapper } = createQueryClientTestHarness();
  const edit = vi.fn();
  const save = vi.mocked(sdk.experimental_agentTeams.save);
  save.mockClear();
  save.mockResolvedValueOnce({ ...base, revision: base.revision + 1 });
  render(
    <WorkspaceTeamBuilder
      team={base}
      ru
      projectName="Project"
      onBack={vi.fn()}
      onEdit={edit}
    />,
    { wrapper },
  );
  fireEvent.click(screen.getByText("Параллельно до 3"));
  fireEvent.click(await screen.findByText("До 3 ролей"));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Параллельно до 3"));
  fireEvent.click(await screen.findByText("До 4 ролей"));
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save).toHaveBeenCalledWith({
    projectId: base.projectId,
    expectedRevision: base.revision,
    definition: {
      ...base,
      revision: base.revision + 1,
      limits: { ...base.limits, maxConcurrentExecutions: 4 },
    },
  });
  expect(edit).not.toHaveBeenCalled();
});

it("lets the coordinator connection bend without changing dispatch into an outcome", async () => {
  const { wrapper } = createQueryClientTestHarness();
  const save = vi.mocked(sdk.experimental_agentTeams.save).mockClear();
  const view = render(
    <WorkspaceTeamBuilder
      team={team}
      projectName="P"
      ru
      onBack={vi.fn()}
      onEdit={vi.fn()}
    />,
    { wrapper },
  );
  const first = view.container.querySelector(".workspace-graph-link-hit")!;
  fireEvent.click(first);
  expect(screen.getByRole("button", { name: "Начало" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Конец" })).toBeTruthy();
  const bend = screen.getByRole("button", { name: "Изгиб" });
  const x = parseFloat(bend.style.left);
  fireEvent.keyDown(bend, { key: "ArrowRight" });
  await waitFor(() => expect(parseFloat(bend.style.left)).toBeGreaterThan(x));
  expect(screen.queryByRole("button", { name: "При ошибке" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Удалить связь" })).toBeNull();
  expect(save).not.toHaveBeenCalled();
  fireEvent.keyDown(bend, { key: "Delete" });
});

it("runs a local demo step, stops and resets without sending work", () => {
  const { wrapper } = createQueryClientTestHarness();
  const { container } = render(
    <WorkspaceTeamBuilder
      team={team}
      projectName="Demo"
      ru
      onBack={vi.fn()}
      onEdit={vi.fn()}
    />,
    { wrapper },
  );
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  click("Запустить демо");
  click("Пауза");
  click("Шаг");
  expect(
    container.querySelector('.workspace-role-state[data-status="running"]'),
  ).toBeTruthy();
  const activeCards = () =>
    container.querySelectorAll('.workspace-role-activity[data-running="true"]');
  expect(activeCards()).toHaveLength(1);
  click("Остановить демо");
  expect(activeCards()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Запустить демо" })).toBeTruthy();
  expect(
    container.querySelector('.workspace-role-state[data-status="running"]'),
  ).toBeNull();
  click("Шаг");
  click("Шаг");
  click("Шаг");
  click("Обмен");
  expect(screen.getByText("Оркестратор → Разработчик")).toBeTruthy();
  click("Задачи");
  click("Шаг");
  click("Имитировать ошибку");
  click("Повторить");
  expect(screen.getByText(/попытка 2/)).toBeTruthy();
  click("Сбросить задачи");
  expect(screen.queryByText(/попытка 2/)).toBeNull();
  click("Выйти из демо");
  expect(screen.getByRole("button", { name: "Запустить демо" })).toBeTruthy();
});
it("routes demo success and failure separately and terminates controller return", () => {
  let state = demoTransition(team, null, "step");
  for (let i = 0; i < 3; i++) state = demoTransition(team, state, "step");
  expect(state.mode).toBe("manual");
  const playing = demoTransition(team, state, "play");
  expect(playing.mode).toBe("running");
  const paused = demoTransition(team, playing, "play");
  expect(demoTransition(team, paused, "step").mode).toBe("paused");
  expect(demoTransition(team, paused, "stop").mode).toBe("idle");
  expect(state.tasks[1]?.role).toBe("role-1");
  const failed = demoTransition(team, state, { fail: 1 });
  expect(failed.tasks[2]?.role).toBe("role-0");
  expect(failed.tasks[2]?.trail).toEqual(["dispatch-1", "failure-1"]);
  const retry = demoTransition(team, failed, { retry: 1 });
  expect(retry.tasks.map((t) => t.role)).toEqual(["role-0", "role-1"]);
  expect(retry.tasks[1]).toMatchObject({
    attempt: 2,
    status: "queued",
    parent: 0,
  });
  for (let i = 0; i < 32 && !finished(state); i++)
    state = demoTransition(team, state, "step");
  expect(state.tasks.map((t) => t.role)).toEqual([
    "role-0",
    "role-1",
    "role-2",
    "role-3",
    "role-4",
    "role-5",
    "role-0",
  ]);
  expect(finished(state)).toBe(true);
  expect(demoTransition(team, state, "play").tasks).toHaveLength(1);
  expect(
    demoTransition({ ...team, revision: team.revision + 1 }, state, "step")
      .tasks,
  ).toHaveLength(1);
});
