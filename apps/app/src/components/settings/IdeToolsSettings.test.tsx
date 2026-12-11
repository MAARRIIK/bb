// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
  act,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { IdeHelper } from "./IdeHelper";
import {
  ScopedIdeSearch,
  PortableUiSettings,
  IdeDiagnostics,
} from "./IdeToolsSettings";
const api = vi.hoisted(() => ({
  prepare: vi.fn(),
  search: vi.fn(),
  preferencesExport: vi.fn(),
  preferencesApply: vi.fn(),
  preferencesReset: vi.fn(),
  diagnostics: vi.fn(),
}));
const commands = vi.hoisted(() => ({ available: vi.fn(), dispatch: vi.fn() }));
vi.mock("@/components/commands/AppCommandProvider", async () => ({
  ...(await vi.importActual<
    typeof import("@/components/commands/AppCommandProvider")
  >("@/components/commands/AppCommandProvider")),
  useAppCommandRunner: () => ({
    isCommandAvailable: commands.available,
    dispatch: commands.dispatch,
    getShortcutCommand: () => null,
  }),
}));
vi.mock("@/lib/interface-language", async () => ({
  ...(await vi.importActual<typeof import("@/lib/interface-language")>(
    "@/lib/interface-language",
  )),
  useInterfaceTranslation: () => ({
    t: (v: string) => (v === "New thread" ? "Новый диалог" : v),
  }),
}));
vi.mock("@/hooks/queries/system-queries", async () => ({
  ...(await vi.importActual<typeof import("@/hooks/queries/system-queries")>(
    "@/hooks/queries/system-queries",
  )),
  useUiPreferences: () => ({ data: undefined }),
}));
vi.mock("@/lib/sdk", () => ({
  sdk: {
    experimental_ideTools: api,
    projects: { list: async () => [{ id: "p", name: "Project" }] },
    hosts: {
      list: async () => [
        { id: "a", name: "Host A" },
        { id: "b", name: "Host B" },
      ],
    },
    environments: { list: async () => [] },
  },
}));
function Location() {
  const l = useLocation();
  return <output data-testid="location">{JSON.stringify(l.state)}</output>;
}
function mount(children: React.ReactNode) {
  return render(
    <MemoryRouter>
      {children}
      <Location />
    </MemoryRouter>,
  );
}
const values = {
  "threadContextCard.pinned": true,
  "sidebar.updates.providerCli": true,
};
const revisions = Object.fromEntries(Object.keys(values).map((k) => [k, 1]));
const snapshot = { document: { schemaVersion: 1, values }, revisions };
beforeEach(() => {
  vi.resetAllMocks();
});
afterEach(cleanup);
describe("explicit IDE tools", () => {
  it("keeps the selected host when opening a project search result", async () => {
    api.search.mockResolvedValue({
      projectId: "p",
      hostId: "a",
      query: "Project",
      results: [{ kind: "project", id: "p", label: "Project" }],
      nextCursor: null,
      fileStatus: "not-requested",
    });
    mount(<ScopedIdeSearch />);
    await screen.findByRole("option", { name: /Host A/ });
    fireEvent.change(screen.getByLabelText("Search project ID"), {
      target: { value: "p" },
    });
    fireEvent.change(screen.getByLabelText("Search host ID"), {
      target: { value: "a" },
    });
    fireEvent.change(screen.getByLabelText("Scoped search query"), {
      target: { value: "Project" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "project · Project" }),
    );
    expect(screen.getByTestId("location").textContent).toContain(
      '"newEnvironmentHostId":"a"',
    );
  });
  it("finds localized available commands and uses the existing command dispatcher without widening search", async () => {
    commands.available.mockImplementation((id: string) => id === "thread.new");
    mount(<ScopedIdeSearch />);
    fireEvent.change(screen.getByLabelText("Scoped search query"), {
      target: { value: "Новый" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Новый диалог" }),
    );
    expect(commands.dispatch).toHaveBeenCalledExactlyOnceWith(
      "thread.new",
      null,
    );
    expect(api.search).not.toHaveBeenCalled();
  });
  it("previews only selected context, never auto sends and keeps inputs on error", async () => {
    api.prepare
      .mockRejectedValueOnce(Error("offline"))
      .mockImplementationOnce(async (input) => ({
        schemaVersion: 1,
        context: input.context,
        draft: "REVIEW " + input.question + " " + input.context,
        automaticModelCalls: 0,
        action: "review-in-composer",
      }));
    mount(<IdeHelper />);
    fireEvent.change(screen.getByLabelText("Helper question"), {
      target: { value: "How to change account?" },
    });
    fireEvent.change(screen.getByLabelText("Helper context"), {
      target: { value: "my selected context" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Подготовить предложение" }),
    );
    await screen.findByText("offline");
    expect(screen.getByLabelText("Helper question")).toHaveProperty(
      "value",
      "How to change account?",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Подготовить предложение" }),
    );
    await screen.findByText(
      "REVIEW How to change account? my selected context",
    );
    expect(screen.getByTestId("location").textContent).toBe("null");
    fireEvent.click(
      screen.getByRole("button", { name: "Открыть черновик в диалоге" }),
    );
    expect(screen.getByTestId("location").textContent).toContain(
      '"initialPrompt":"REVIEW How to change account? my selected context"',
    );
    expect(api.prepare).toHaveBeenLastCalledWith({
      question: "How to change account?",
      context: "my selected context",
    });
  });
  it("rejects a late helper proposal after the user edits its context", async () => {
    let resolve!: (x: unknown) => void;
    api.prepare.mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    mount(<IdeHelper />);
    fireEvent.change(screen.getByLabelText("Helper question"), {
      target: { value: "question" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Подготовить предложение" }),
    );
    fireEvent.change(screen.getByLabelText("Helper context"), {
      target: { value: "new scope" },
    });
    await act(async () =>
      resolve({
        draft: "OLD",
        context: "",
        schemaVersion: 1,
        automaticModelCalls: 0,
        action: "review-in-composer",
      }),
    );
    expect(screen.queryByText("OLD")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Открыть черновик в диалоге" }),
    ).toBeNull();
  });
  it("requires scope and ignores stale search responses after host/query changes", async () => {
    let resolve!: (x: unknown) => void;
    api.search
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      )
      .mockResolvedValue({
        projectId: "p",
        hostId: "b",
        query: "new",
        results: [],
        nextCursor: null,
        fileStatus: "not-requested",
      });
    mount(<ScopedIdeSearch />);
    fireEvent.change(screen.getByLabelText("Scoped search query"), {
      target: { value: "old" },
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(api.search).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Search project ID"), {
      target: { value: "p" },
    });
    fireEvent.change(screen.getByLabelText("Search host ID"), {
      target: { value: "a" },
    });
    await waitFor(() => expect(api.search).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText("Search host ID"), {
      target: { value: "b" },
    });
    fireEvent.change(screen.getByLabelText("Scoped search query"), {
      target: { value: "new" },
    });
    await screen.findByText("Ничего не найдено");
    await act(async () =>
      resolve({
        projectId: "p",
        hostId: "a",
        query: "old",
        results: [{ kind: "thread", id: "private-old", label: "OLD PRIVATE" }],
        nextCursor: null,
        fileStatus: "not-requested",
      }),
    );
    expect(screen.queryByText(/OLD PRIVATE/)).toBeNull();
    expect(api.search.mock.calls[0]![1].signal.aborted).toBe(true);
  });
  it("confirms a narrow reset and preserves the imported document on conflict", async () => {
    api.preferencesExport.mockResolvedValue(snapshot);
    api.preferencesApply.mockRejectedValue(Error("changed on another client"));
    api.preferencesReset.mockResolvedValue(snapshot);
    mount(<PortableUiSettings />);
    fireEvent.click(screen.getByRole("button", { name: "Обновить настройки" }));
    await screen.findByRole("button", {
      name: "Сбросить переносимые настройки",
    });
    fireEvent.change(screen.getByLabelText("Import UI preferences JSON"), {
      target: { value: JSON.stringify(snapshot.document) },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Проверить и применить импорт" }),
    );
    await screen.findByText("changed on another client");
    expect(screen.getByLabelText("Import UI preferences JSON")).toHaveProperty(
      "value",
      JSON.stringify(snapshot.document),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Сбросить переносимые настройки" }),
    );
    expect(api.preferencesReset).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Отмена сброса" }));
    expect(api.preferencesReset).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Сбросить переносимые настройки" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Подтвердить сброс интерфейса" }),
    );
    await waitFor(() =>
      expect(api.preferencesReset).toHaveBeenCalledExactlyOnceWith({
        expectedRevisions: revisions,
      }),
    );
  });
  it("invalidates old diagnostics when the selected thread changes", async () => {
    let resolve!: (x: unknown) => void;
    api.diagnostics.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    mount(<IdeDiagnostics />);
    fireEvent.change(screen.getByLabelText("Diagnostic thread ID"), {
      target: { value: "a" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Прочитать диагностику" }),
    );
    fireEvent.change(screen.getByLabelText("Diagnostic thread ID"), {
      target: { value: "b" },
    });
    await act(async () => resolve({ threadId: "a", status: "OLD-DIAGNOSTIC" }));
    expect(screen.queryByText(/OLD-DIAGNOSTIC/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Экспортировать диагностику" }),
    ).toBeNull();
  });
});
