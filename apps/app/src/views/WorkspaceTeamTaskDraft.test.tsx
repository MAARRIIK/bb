// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { agentTeamDefinitionSchema } from "@bb/domain";
import { MemoryRouter } from "react-router-dom";
import { getPromptDraftAccessor } from "@/hooks/usePromptDraftStorage";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { sdk } from "@/lib/sdk";
import { WorkspaceTeamTaskDraft } from "./WorkspaceTeamTaskDraft";

vi.mock("@/lib/sdk", () => ({
  sdk: { experimental_agentTeams: { list: vi.fn(), bind: vi.fn() } },
}));
vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useProjectDetailRealtimeSubscription: vi.fn(),
}));

const roles = [
  { id: "chief", name: "Chief", kind: "orchestrator" },
  { id: "worker", name: "Worker", kind: "worker" },
];
const base = agentTeamDefinitionSchema.parse({
  id: "team",
  projectId: "project",
  name: "Delivery",
  revision: 7,
  entryRoleId: "chief",
  roles: roles.map((role) => ({
    ...role,
    providerId: "codex",
    model: "model",
    permissionMode: "accept-edits",
    accountBindingId: null,
    delegation: {
      enabled: false,
      allowedRoleIds: [],
      maxChildren: 0,
      maxConcurrentChildren: 0,
    },
    reasoningLevel: "medium",
    instructions: { systemPrompt: "", rules: "", revision: 0 },
  })),
  instructions: { rules: "", revision: 0 },
  edges: [],
  limits: { maxConcurrentExecutions: 1, maxTasks: 3, maxDepth: 2 },
});

afterEach(() => {
  cleanup();
  getPromptDraftAccessor({ kind: "new-thread" }).clear();
  vi.resetAllMocks();
});

function show(
  mode: "task" | "message",
  retryDraft?: { title: string; roleId: string },
) {
  const { wrapper } = createQueryClientTestHarness();
  const close = vi.fn();
  vi.mocked(sdk.experimental_agentTeams.list).mockResolvedValue({
    teams: [base],
    binding: {
      projectId: base.projectId,
      teamId: base.id,
      revision: 4,
      updatedAt: 10,
    },
  });
  render(
    <MemoryRouter>
      <WorkspaceTeamTaskDraft
        retryDraft={retryDraft}
        team={base}
        ru
        mode={mode}
        onClose={close}
      />
    </MemoryRouter>,
    { wrapper },
  );
  return close;
}

it("composes one unsent message for the selected role without changing the project binding", async () => {
  const close = show("message");
  await screen.findByText("Команда проекта · Delivery");
  expect(screen.queryByLabelText("Название задачи")).toBeNull();
  const button = screen.getByRole("button", { name: "Открыть черновик" });
  const role = screen.getByRole("button", { name: "Кому" });
  expect(role.textContent).toContain("Chief");
  fireEvent.keyDown(role, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Worker" }));
  const message = screen.getByLabelText("Сообщение");
  fireEvent.change(message, { target: { value: "  " } });
  expect(button.hasAttribute("disabled")).toBe(true);
  fireEvent.change(message, { target: { value: "  Нужна проверка  " } });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(close).toHaveBeenCalledOnce();
  expect(getPromptDraftAccessor({ kind: "new-thread" }).getCurrent().text).toBe(
    "Нужна проверка\n\nКоманда: Delivery\nКому: Worker",
  );
  expect(sdk.experimental_agentTeams.bind).not.toHaveBeenCalled();
});

it("keeps the task title on the first line used by the activity API", async () => {
  show("task");
  await screen.findByText("Команда проекта · Delivery");
  fireEvent.change(screen.getByLabelText("Название задачи"), {
    target: { value: "Проверка" },
  });
  fireEvent.change(screen.getByLabelText("Описание"), {
    target: { value: "Описание работы" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Открыть черновик" }));
  expect(getPromptDraftAccessor({ kind: "new-thread" }).getCurrent().text).toBe(
    "Проверка\n\nКоманда: Delivery\nИсполнитель: Chief\n\nОписание работы",
  );
});

it("preselects the previous role and title for review before retry", async () => {
  show("task", { title: "Review", roleId: "worker" });
  await screen.findByText("Команда проекта · Delivery");
  expect(
    (screen.getByLabelText("Название задачи") as HTMLInputElement).value,
  ).toBe("Review");
  expect(screen.getByText("Worker")).toBeTruthy();
  expect(sdk.experimental_agentTeams.bind).not.toHaveBeenCalled();
});
