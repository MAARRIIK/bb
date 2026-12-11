import { useId, useState } from "react";
import { Icon } from "@bb/shared-ui/icon";
import { PersistentResponsiveDrawerShell } from "@bb/shared-ui/responsive-overlay";
import { WorkspaceProviderIcon } from "./WorkspaceProviderIcon";
import { invalidateAgentTeamDestinationQuery } from "@/hooks/cache-owners/agent-team-cache-owner";
import { useInfiniteQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import type { AgentTeamActivity, AgentTeamDefinition } from "@bb/domain";
import { useSidebarThreads } from "@/lib/plugin-sidebar-hooks";
import { sdk } from "@/lib/sdk";

type Cursor = { cursor: string; requestId: string; generation: number } | null;
type Item = AgentTeamActivity["items"][number];
const MAX_PAGES = 20;
export function useWorkspaceTeamRequests(
  team: Pick<AgentTeamDefinition, "id" | "projectId">,
) {
  const sidebar = useSidebarThreads();
  const threads = sidebar.threads.filter(
    (thread) =>
      thread.projectId === team.projectId &&
      !thread.isHidden &&
      !thread.isArchived,
  );
  const [selectedThreadId, selectThread] = useState("");
  const selected = threads.find((thread) => thread.id === selectedThreadId);
  const queryClient = useQueryClient();
  const queryKey = [
    "workspace-team-requests",
    team.projectId,
    team.id,
    selectedThreadId,
  ];
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: null as Cursor,
    enabled: selected !== undefined,
    queryFn: async ({ pageParam, signal }) => {
      const result = await sdk.experimental_agentTeams.activity({
        threadId: selectedThreadId,
        limit: 100,
        signal,
        ...(pageParam
          ? { requestId: pageParam.requestId, cursor: pageParam.cursor }
          : {}),
      });
      if (
        result &&
        (result.request.projectId !== team.projectId ||
          result.request.teamId !== team.id ||
          result.request.originThreadId !== selectedThreadId)
      )
        throw new Error("team_activity_scope_mismatch");
      if (
        pageParam &&
        (!result ||
          result.request.id !== pageParam.requestId ||
          result.request.generation !== pageParam.generation)
      )
        throw new Error("team_activity_generation_changed");
      return result;
    },
    getNextPageParam: (last, pages): Cursor | undefined =>
      last?.nextCursor && pages.length < MAX_PAGES
        ? {
            cursor: last.nextCursor,
            requestId: last.request.id,
            generation: last.request.generation,
          }
        : undefined,
    retry: false,
    staleTime: 5000,
    refetchInterval: query => {
      const first=query.state.data?.pages[0];
      return !query.state.error && first?.request.status==="running" && query.state.data?.pages.length===1?1500:false;
    },
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const pages = selected && !query.isError ? query.data?.pages : undefined;
  const request = pages?.[0]?.request ?? null;
  const items = pages?.flatMap((page) => page?.items ?? []) ?? [];
  const tasks = [
    ...new Map(
      items
        .filter((item) => item.generationCurrent)
        .map((item) => [item.task.id, item]),
    ).values(),
  ];
  const stop = useMutation({
    mutationFn: async (target: NonNullable<typeof request>) => {
      const threadId = target.originThreadId;
      const {activeTeamLaunch: active} = await sdk.experimental_agentTeams.destination({threadId});
      if (!active || active.requestId !== target.id || active.requestGeneration !== target.generation)
        throw new Error("team_stop_target_changed");
      await sdk.threads.stop({
        threadId,
        team: {launchId: active.launchId, requestId: active.requestId, requestGeneration: active.requestGeneration},
      });
    },
    retry: false,
    onSettled: async (_, __, target) => {
      await Promise.all([
        invalidateAgentTeamDestinationQuery(queryClient, target.originThreadId),
        queryClient.invalidateQueries({queryKey: ["workspace-team-requests", target.projectId, target.teamId, target.originThreadId], exact: true}),
      ]);
    }
  });
  const canStop = request?.status === "running" && !stop.isPending;
  return {
    stopRequest: canStop ? () => stop.mutate(request) : undefined,
    stopFailed: stop.isError && stop.variables.originThreadId === selectedThreadId && stop.variables.id === request?.id && stop.variables.generation === request.generation,
    threads,
    selectedThreadId,
    selectThread,
    selected,
    status: sidebar.status,
    query,
    request,
    items,
    tasks,
    partial: pages?.at(-1)?.nextCursor != null,
    refresh: () => queryClient.resetQueries({ queryKey, exact: true }),
  };
}
type State = ReturnType<typeof useWorkspaceTeamRequests>;
export function statusLabel(status: string, ru: boolean) {
  if (!ru) return status;
  return (
    (
      {
        queued: "в очереди",
        running: "в работе",
        waiting: "ожидает",
        completed: "готово",
        succeeded: "готово",
        failed: "ошибка",
        cancelled: "остановлена",
        "waiting-children": "ожидает подзадачи",
        "awaiting-verification": "на проверке",
      } as Record<string, string>
    )[status] ?? status
  );
}
function RequestPicker({ state, ru }: { state: State; ru: boolean }) {
  const id = useId();
  return (
    <div className="workspace-request-picker">
      <label htmlFor={id}>{ru ? "Диалог команды" : "Team conversation"}</label>
      <select
        id={id}
        value={state.selectedThreadId}
        onChange={(event) => state.selectThread(event.target.value)}
        disabled={state.status !== "ready"}
      >
        <option value="">
          {ru ? "Выберите диалог" : "Select conversation"}
        </option>
        {state.selectedThreadId && !state.selected ? (
          <option value={state.selectedThreadId}>
            {ru ? "Диалог недоступен" : "Conversation unavailable"}
          </option>
        ) : null}
        {state.threads.map((thread) => (
          <option key={thread.id} value={thread.id}>
            {thread.displayTitle}
          </option>
        ))}
      </select>
      {state.selected ? (
        <button
          type="button"
          className="workspace-plain"
          disabled={state.query.isFetching}
          onClick={() => void state.refresh()}
        >
          {ru ? "Обновить" : "Refresh"}
        </button>
      ) : null}
    </div>
  );
}
function RequestNotice({ state, ru }: { state: State; ru: boolean }) {
  if (state.status === "loading")
    return (
      <p role="status">
        {ru ? "Загрузка диалогов…" : "Loading conversations…"}
      </p>
    );
  if (state.status === "error")
    return (
      <p role="alert">
        {ru
          ? "Не удалось загрузить диалоги проекта."
          : "Could not load project conversations."}
      </p>
    );
  if (!state.selected)
    return (
      <p>
        {ru
          ? "Выберите диалог проекта для просмотра его последнего запроса этой команды."
          : "Select a project conversation to view its latest request for this team."}
      </p>
    );
  if (state.query.isError) {
    const message =
      state.query.error instanceof Error ? state.query.error.message : "";
    return (
      <p role="alert">
        {message.includes("team_activity_scope_mismatch")
          ? ru
            ? "Последний запрос диалога относится к другой команде."
            : "The latest conversation request belongs to another team."
          : message.includes("team_activity_generation_changed")
            ? ru
              ? "Запрос изменился. Обновите просмотр сначала."
              : "The request changed. Refresh from the start."
            : ru
              ? "Не удалось загрузить запрос. Обновите просмотр сначала."
              : "Could not load the request. Refresh from the start."}
      </p>
    );
  }
  if (state.query.isPending)
    return <p role="status">{ru ? "Загрузка запроса…" : "Loading request…"}</p>;
  if (!state.request)
    return (
      <p>
        {ru
          ? "В этом диалоге пока нет запроса команды."
          : "This conversation has no team request yet."}
      </p>
    );
  return (
    <p className="workspace-request-snapshot">
      {ru ? "Запрос" : "Request"} {state.request.id} · r
      {state.request.definitionRevision} ·{" "}
      {statusLabel(state.request.status, ru)}
      {state.partial
        ? ru
          ? " · показана часть записей"
          : " · partial view"
        : ""}
    </p>
  );
}
function RequestPaging({ state, ru }: { state: State; ru: boolean }) {
  return state.selected && !state.query.isError && state.query.hasNextPage ? (
    <button
      type="button"
      className="workspace-outline"
      disabled={state.query.isFetching}
      onClick={() => void state.query.fetchNextPage()}
    >
      {ru ? "Показать ещё" : "Show more"}
    </button>
  ) : null;
}
function taskName(item: Item) {
  return item.task.title ?? item.task.id;
}
function ActivityTime({ value, ru }: { value: number | null; ru: boolean }) {
  if (value === null) return <span className="workspace-event-time">—</span>;
  const date = new Date(value);
  return <time className="workspace-event-time" dateTime={date.toISOString()} title={date.toLocaleString(ru ? "ru-RU" : "en-GB")}>{date.toLocaleTimeString(ru ? "ru-RU" : "en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })}</time>;
}
function TaskRole({ item }: { item: Item }) {
  return (
    <span className="workspace-task-role">
      {item.configuredRole ? <WorkspaceProviderIcon providerKind="agent" provider={{ id: item.configuredRole.providerId, icon: "Code", logoUrl: null }} className="size-5" /> : null}
      {taskRole(item)}
    </span>
  );
}
function taskRole(item: Item) {
  return item.configuredRole?.name ?? item.task.roleId;
}
export function WorkspaceTeamQueue({
  state,
  ru,
  onNewTask,
}: {
  state: State;
  ru: boolean;
  onNewTask?: () => void;
}) {
  const [filter, setFilter] = useState("all");
  const [openedTaskId, setOpenedTaskId] = useState<string | null>(null);
  const openedTask = state.tasks.find((item) => item.task.id === openedTaskId);
  const groups = [
    { id: "all", label: ru ? "Все" : "All", items: state.tasks },
    {
      id: "running",
      label: ru ? "В работе" : "Running",
      items: state.tasks.filter((item) =>
        ["running", "waiting-children", "awaiting-verification"].includes(
          item.task.status,
        ),
      ),
    },
    {
      id: "queued",
      label: ru ? "Очередь" : "Queued",
      items: state.tasks.filter((item) => item.task.status === "queued"),
    },
    {
      id: "done",
      label: ru ? "Готово" : "Done",
      items: state.tasks.filter((item) =>
        ["completed", "succeeded"].includes(item.task.status),
      ),
    },
  ];
  return (
    <aside className="workspace-team-queue">
      <header>
        <h2 className="text-base font-semibold">
          {ru ? "Очередь задач" : "Task queue"}
        </h2>
        <button
          type="button"
          className="workspace-outline"
          disabled={!onNewTask}
          onClick={onNewTask}
        >
          {ru ? "＋ Задача" : "+ Task"}
        </button>
      </header>
      <RequestPicker state={state} ru={ru} />
      {state.request ? <div className="workspace-queue-progress" aria-label={ru ? "Состояния задач" : "Task states"}>{state.tasks.map((item) => <i key={item.task.id} data-status={item.task.status} />)}</div> : null}
      <div className="workspace-queue-filters">
        {groups.map((group) => (
          <button
            type="button"
            key={group.id}
            aria-pressed={filter === group.id}
            onClick={() => setFilter(group.id)}
          >
            {group.label} {state.request ? group.items.length : "—"}
          </button>
        ))}
      </div>
      <RequestNotice state={state} ru={ru} />
      {groups
        .find((group) => group.id === filter)
        ?.items.map((item) => (
          <button type="button" key={item.task.id} className="workspace-queue-task" onClick={() => setOpenedTaskId(item.task.id)}>
            <small>{statusLabel(item.task.status, ru)}</small>
            <strong>{taskName(item)}</strong>
            <span>{taskRole(item)}{item.execution ? (ru ? " · попытка " : " · attempt ") + item.execution.attempt : ""}</span>
          </button>
        ))}
      <RequestPaging state={state} ru={ru} />
      {openedTask ? <TaskDetails item={openedTask} ru={ru} onClose={() => setOpenedTaskId(null)} /> : null}
    </aside>
  );
}
export function WorkspaceTeamRequestTab({
  state,
  ru,
  tab,
  onNewTask,
}: {
  state: State;
  ru: boolean;
  tab: "tasks" | "exchange";
  onNewTask?: () => void;
}) {
  const [openedTaskId, setOpenedTaskId] = useState<string | null>(null);
  const openedTask = state.tasks.find((item) => item.task.id === openedTaskId);
  return (
    <section className="workspace-team-request-tab">
      <header>
        <h2>
          {tab === "tasks"
            ? ru
              ? "Задачи команды"
              : "Team tasks"
            : ru
              ? "Обмен и события"
              : "Exchange and events"}
        </h2>
        {tab === "tasks" ? (
          <button
            className="workspace-primary"
            type="button"
            disabled={!onNewTask}
            onClick={onNewTask}
          >
            {ru ? "＋ Задача" : "+ Task"}
          </button>
        ) : null}
      </header>
      <RequestPicker state={state} ru={ru} />
      <RequestNotice state={state} ru={ru} />
      {state.request && tab === "tasks" ? (
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th>{ru ? "Задача" : "Task"}</th>
                <th>{ru ? "Роль" : "Role"}</th>
                <th>{ru ? "Состояние" : "Status"}</th>
                <th><span className="sr-only">{ru ? "Действия" : "Actions"}</span></th>
              </tr>
            </thead>
            <tbody>
              {state.tasks.map((item) => (
                <tr key={item.task.id}>
                  <td>{taskName(item)}</td>
                  <td><TaskRole item={item} /></td>
                  <td>{statusLabel(item.task.status, ru)}</td>
                  <td><button type="button" className="workspace-outline" aria-label={(ru ? "Открыть задачу " : "Open task ") + item.task.id} onClick={() => setOpenedTaskId(item.task.id)}>{ru ? "Открыть" : "Open"}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {state.request && tab === "exchange"
        ? [...state.items].sort((a, b) => (b.activityAt ?? 0) - (a.activityAt ?? 0)).map((item, index) => (
            <article
              className="workspace-team-event"
              key={[
                item.task.id,
                item.execution?.id,
                item.input?.id,
                index,
              ].join(":")}
            >
              <ActivityTime value={item.activityAt} ru={ru} />
              <div className="workspace-team-event-body">
                <span>{diagnosticLabel(item.diagnostic, ru)}: {taskName(item)}</span>
                <small><TaskRole item={item} />{item.execution ? (ru ? " · попытка " : " · attempt ") + item.execution.attempt : ""}</small>
              </div>
            </article>
          ))
        : null}
      <RequestPaging state={state} ru={ru} />
      {openedTask ? <TaskDetails item={openedTask} ru={ru} onClose={() => setOpenedTaskId(null)} /> : null}
    </section>
  );
}

function diagnosticLabel(status: Item["diagnostic"], ru: boolean) {
  if (!ru) return status;
  return ({
    "stale-generation": "Предыдущая версия запроса",
    "stopping-awaiting-terminal": "Остановка: ожидается завершение",
    cancelled: "Задача остановлена",
    failed: "Ошибка выполнения",
    "awaiting-verification": "Ожидает проверки",
    "waiting-children": "Ожидает подзадачи",
    "native-dispatch-uncertain": "Уточняется состояние запуска",
    "awaiting-native-acceptance": "Ожидает подтверждения запуска",
    "native-running": "Выполняется",
    settled: "Выполнение завершено",
    queued: "Задача в очереди",
    "awaiting-execution": "Ожидает исполнителя",
  })[status];
}
function TaskDetails({ item, ru, onClose }: { item: Item; ru: boolean; onClose: () => void }) {
  return (
    <PersistentResponsiveDrawerShell desktopCentered open onOpenChange={(open) => { if (!open) onClose(); }} srLabel={ru ? "Задача команды" : "Team task"} contentClassName="mx-auto workspace-account-dialog-shell">
      <section className="workspace-account-dialog workspace-team-task-details">
        <button type="button" className="workspace-dialog-close" aria-label={ru ? "Закрыть" : "Close"} onClick={onClose}><Icon name="X" className="size-4" /></button>
        <h2>{taskName(item)}</h2>
        <TaskRole item={item} />
        <p>{diagnosticLabel(item.diagnostic, ru)}</p>
        <dl>
          {[
            ["ID", item.task.id],
            [ru ? "Изменено" : "Updated", item.activityAt === null ? "—" : new Date(item.activityAt).toLocaleString(ru ? "ru-RU" : "en-GB")],
            [ru ? "Состояние" : "Status", statusLabel(item.task.status, ru)],
            [ru ? "Модель" : "Model", item.configuredRole?.model ?? "—"],
            [ru ? "Попытка" : "Attempt", item.execution?.attempt ?? "—"],
            [ru ? "Результат" : "Result", item.result?.verdict ?? "—"],
          ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
        <div className="workspace-dialog-actions"><button type="button" className="workspace-primary" onClick={onClose}>{ru ? "Закрыть" : "Close"}</button></div>
      </section>
    </PersistentResponsiveDrawerShell>
  );
}
