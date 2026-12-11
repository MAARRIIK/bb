// @vitest-environment jsdom
import { writeFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { agentTeamDefinitionSchema } from "@bb/domain";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { createControllerTeamGraph } from "@/components/settings/project-team-graph-draft";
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
it("keeps the entry role legible in a narrow pane without moving graph nodes", () => {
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
    expect(screen.getByText("92% · авто")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Уменьшить" }));
    expect(screen.getByText("82%")).toBeTruthy();
    fireEvent.click(screen.getByText("Авто"));
    expect(screen.getByText("92% · авто")).toBeTruthy();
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
  expect(
    screen.getByText(/Черновик · запуск со стрелками недоступен/),
  ).toBeTruthy();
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
    fireEvent.keyDown(card, { key: "Escape" });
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
