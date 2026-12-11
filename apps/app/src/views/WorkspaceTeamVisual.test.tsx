// @vitest-environment jsdom
import { writeFileSync } from "node:fs";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { agentTeamDefinitionSchema, agentTeamActivitySchema } from "@bb/domain";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { createControllerTeamGraph } from "@/components/settings/project-team-graph-draft";
import { WorkspaceTeamBuilder } from "./WorkspaceTeamBuilder";
import { WorkspaceTeams } from "./WorkspaceTeams";
import { ProjectTeamEditor } from "@/components/settings/ProjectTeamEditor";
import { sdk } from "@/lib/sdk";
vi.mock("@/lib/sdk", () => ({
  sdk: {
    plugins: { callRpc: vi.fn() },
    hosts: { list: vi.fn(async () => []) },
    environments: { list: vi.fn(async () => []), get: vi.fn() },
    providers: {
      list: vi.fn(async () => []),
      models: vi.fn(),
      accountBindings: vi.fn(async () => []),
    },
    experimental_agentTeams: { activity: vi.fn(), save: vi.fn(), list: vi.fn() },
  },
}));
vi.mock("@/lib/interface-language", async (original) => ({
  ...(await original<typeof import("@/lib/interface-language")>()),
  useResolvedInterfaceLanguage: () => "ru",
}));
vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));
vi.mock("@/lib/ui-preferences/synced-preference-atom", async () => {
  const { atom } = await import("jotai");
  return { createSyncedPreferenceAtom: () => atom([]) };
});
vi.mock("@/lib/plugin-sidebar-hooks", () => ({
  useSidebarThreads: () => ({
    status: "ready",
    threads: [
      {
        id: "visual-origin",
        projectId: "visual-project",
        displayTitle: "Проверка интерфейса",
        isHidden: false,
        isArchived: false,
      },
    ],
  }),
}));
vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemProviders: () => ({ data: [] }),
}));
vi.mock("@bb/shared-ui/lib/shared-resize-observer", () => ({
  observeSharedResize: (
    _element: HTMLElement,
    options: { write: (size: { width: number; height: number }) => void },
  ) => {
    options.write({ width: 955, height: 666.203125 });
    return () => {};
  },
}));
const roles = [
  ["Оркестратор", "codex", "gpt-6.1-sol"],
  ["Разработчик", "codex", "gpt-6.1-sol"],
  ["Исследователь", "acp-antigravity-acp", "gemini-4-neon"],
  ["Тестировщик", "acp-qwen-code", "qwen3.8-max"],
  ["DevOps", "acp-kimi-code", "kimi-for-coding"],
  ["Ревьюер", "claude-code", "claude-sonnet-5-5"],
];
const base = agentTeamDefinitionSchema.parse({
  id: "visual-team",
  projectId: "visual-project",
  name: "Разработка продукта",
  revision: 1,
  entryRoleId: "role-0",
  instructions: {
    rules: "Проверять результат перед завершением.",
    revision: 0,
  },
  limits: { maxConcurrentExecutions: 6, maxTasks: 12, maxDepth: 3 },
  roles: roles.map(([name, providerId, model], index) => ({
    id: "role-" + index,
    name,
    providerId,
    model,
    kind: index === 0 ? "orchestrator" : "worker",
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
it("renders the Russian team cards with actual role providers and opens the selected builder without saving", async () => {
  vi.mocked(sdk.experimental_agentTeams.list).mockResolvedValue({ teams: [team], binding: null });
  const { wrapper } = createQueryClientTestHarness();
  const view = render(<WorkspaceTeams projects={[{ id: team.projectId, name: "nvp-infra-ctl" }]} ru />, { wrapper });
  const open = await screen.findByRole("button", { name: "Открыть конструктор →" });
  expect(screen.getByText("6 ролей · 5 провайдера")).toBeTruthy();
  proof("list", view.container.querySelector("section")!);
  fireEvent.click(open);
  expect(screen.getByRole("heading", { name: "Разработка продукта" })).toBeTruthy();
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
});
function proof(name: string, root: Element) {
  const copy = root.cloneNode(true);
  if (!(copy instanceof Element)) throw new Error("Missing visual root");
  const originals = root.querySelectorAll("select");
  copy.querySelectorAll("select").forEach((select, index) => {
    for (const option of select.options) option.toggleAttribute("selected", option.value === originals[index]?.value);
  });
  writeFileSync("/tmp/ai-ide-team-" + name + ".fragment.html", copy.outerHTML);
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it("keeps all Russian team views scoped to an explicitly chosen conversation and does not write or run a team", async () => {
  const response = agentTeamActivitySchema.parse({
    version: 1,
    request: {
      id: "visual-request",
      teamId: team.id,
      projectId: team.projectId,
      originThreadId: "visual-origin",
      status: "running",
      generation: 0,
      definitionRevision: 1,
    },
    policy: {
      advisorActivation: "explicit-thread",
      memoryScope: "project",
      memoryProjectId: team.projectId,
      globalMemory: "explicit-selection",
      advisorVerdict: "advice-only",
    },
    graph: null,
    items: team.roles.map((role, index) => ({
      task: {
        id: "visual-task-" + index,
        parentTaskId: null,
        roleId: role.id,
        status: "queued",
        generation: 0,
      },
      configuredRole: {
        id: role.id,
        name: role.name,
        providerId: role.providerId,
        model: role.model,
      },
      execution: null,
      input: null,
      native: null,
      result: null,
      decision: null,
      branch: null,
      generationCurrent: true,
      diagnostic: "queued",
    })),
    nextCursor: null,
  });
  response.items.unshift({ ...response.items[0]!, generationCurrent: false, diagnostic: "stale-generation", configuredRole: { ...response.items[0]!.configuredRole!, name: "Previous role", model: "old-model" } });
  vi.mocked(sdk.experimental_agentTeams.activity).mockResolvedValue(response);
  vi.mocked(sdk.plugins.callRpc).mockResolvedValue({
    projectId: team.projectId,
    teamId: team.id,
    memory: {
      id: "visual-memory",
      version: 1,
      details: "Проверять результат перед завершением.",
    },
  });
  const { wrapper } = createQueryClientTestHarness();
  const view = render(
    <WorkspaceTeamBuilder
      team={team}
      projectName="nvp-infra-ctl"
      ru
      onBack={vi.fn()}
      onEdit={vi.fn()}
    />,
    { wrapper },
  );
  const root = view.container.querySelector("section")!;
  proof("builder", root);
  expect(sdk.experimental_agentTeams.activity).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Диалог команды"), {
    target: { value: "visual-origin" },
  });
  await screen.findByText("visual-task-0");
  proof("queue", root);
  for (const [label, name] of [
    ["Задачи", "tasks"],
    ["Обмен", "exchange"],
    ["Память", "memory"],
  ]) {
    fireEvent.click(screen.getByRole("button", { name: label }));
    if (name === "memory")
      await screen.findByDisplayValue("Проверять результат перед завершением.");
    proof(name!, root);
    if (name === "tasks") {
      const reads = vi.mocked(sdk.experimental_agentTeams.activity).mock.calls.length;
      fireEvent.click(screen.getByRole("button", { name: "Открыть задачу visual-task-0" }));
      const details = await screen.findByRole("dialog", { name: "Задача команды" });
      expect(within(details).getByText("Оркестратор")).toBeTruthy();
      expect(within(details).getByText("gpt-6.1-sol")).toBeTruthy();
      expect(within(details).queryByText("old-model")).toBeNull();
      expect(sdk.experimental_agentTeams.activity).toHaveBeenCalledTimes(reads);
      fireEvent.click(within(details).getAllByRole("button", { name: "Закрыть" })[0]!);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  }
  expect(sdk.experimental_agentTeams.activity).toHaveBeenCalledWith({
    threadId: "visual-origin",
    limit: 100,
    signal: expect.any(AbortSignal),
  });
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
  expect(
    vi
      .mocked(sdk.plugins.callRpc)
      .mock.calls.every(
        ([input]) => input.method === "experimental_teamMemoryGet",
      ),
  ).toBe(true);
});
it("keeps Russian role instructions as an unsaved draft while switching tabs", async () => {
  const { wrapper } = createQueryClientTestHarness();
  render(
    <ProjectTeamEditor
      team={team}
      open
      session={1}
      initialRoleId="role-0"
      onClose={vi.fn()}
    />,
    { wrapper },
  );
  const input = await screen.findByLabelText("Название роли: Оркестратор");
  await waitFor(() => expect(screen.queryByText("Загрузка…")).toBeNull());
  const dialog = input.closest("[role=dialog]")!;
  proof("role-settings", dialog);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Инструкции" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.change(screen.getByLabelText("Системный промпт роли"), {
    target: { value: "Проверять результат." },
  });
  proof("role-instructions", dialog);
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Основное" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Инструкции" }), {
    button: 0,
    ctrlKey: false,
  });
  expect(screen.getByDisplayValue("Проверять результат.")).toBeTruthy();
  expect(sdk.experimental_agentTeams.save).not.toHaveBeenCalled();
});
