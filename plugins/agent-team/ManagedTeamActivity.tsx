import { useEffect, useId, useState } from "react";
import {
  experimental_useInterfaceLanguage,
  useBbNavigate,
  useSdk,
} from "@get-bb/plugin-sdk/app";
type Activity = NonNullable<
  Awaited<
    ReturnType<ReturnType<typeof useSdk>["experimental_agentTeams"]["activity"]>
  >
>;
type Item = Activity["items"][number];
const labels = {
  ru: {
    title: "Выполнение команды",
    empty: "Принятых запросов команды в этом диалоге пока нет.",
    loading: "Загружаем выполнение команды…",
    refresh: "Обновить сначала",
    stale: "Обновить не удалось. Показаны последние известные данные.",
    more: "Загрузить ещё",
    pageLimit:
      "Достигнут предел просмотра: 2000 записей. Уточните запрос через bb project team activity.",
    request: "Запрос",
    revision: "Ревизия команды",
    generation: "Поколение",
    attempt: "Попытка",
    diagnostics: "Диагностика",
    open: "Открыть исполнение",
    configured: "Настроено",
    actual: "Фактический запуск",
    unknown: "не сообщён",
    historical: "Предыдущая попытка",
    stopping: "Остановка: ожидаем terminal",
    cancelled: "Отменено",
    failed: "Ошибка",
    review: "Проверка",
    rework: "Доработка",
    final: "Итог",
    finalizing: "Подготовка итога",
    waiting: "Ожидание дочерних задач",
    running: "Работает",
    queued: "В очереди",
    pending: "Ожидает исполнения",
    settled: "Исполнение завершено",
    accepted: "Результат принят",
    rejected: "Результат отклонён",
    uncertain: "Приём запуска не подтверждён",
    edge: "Связь",
    source: "Источник",
    node: "Узел",
    noRun: "Исполнение ещё не создано",
    graph: "Граф принятого запроса",
    scope:
      "Показан последний принятый запрос этого диалога. Роли и граф взяты из его снимка; настроенная модель не считается фактическим запуском.",
  },
  en: {
    title: "Team execution",
    empty: "No accepted team requests in this conversation yet.",
    loading: "Loading team execution…",
    refresh: "Refresh from start",
    stale: "Refresh failed. Showing the last known data.",
    more: "Load more",
    pageLimit:
      "Viewing limit reached: 2000 rows. Refine the request with bb project team activity.",
    request: "Request",
    revision: "Team revision",
    generation: "Generation",
    attempt: "Attempt",
    diagnostics: "Diagnostics",
    open: "Open execution",
    configured: "Configured",
    actual: "Actual run",
    unknown: "not reported",
    historical: "Historical attempt",
    stopping: "Stopping: awaiting terminal",
    cancelled: "Cancelled",
    failed: "Failed",
    review: "Review",
    rework: "Rework",
    final: "Final",
    finalizing: "Finalizing",
    waiting: "Waiting for children",
    running: "Running",
    queued: "Queued",
    pending: "Awaiting execution",
    settled: "Execution settled",
    accepted: "Result accepted",
    rejected: "Result rejected",
    uncertain: "Native acceptance unconfirmed",
    edge: "Edge",
    source: "Source",
    node: "Node",
    noRun: "No execution yet",
    graph: "Accepted request graph",
    scope:
      "The latest accepted request of this conversation. Roles and graph come from its snapshot; configured models are not actual run identities.",
  },
};
function itemStatus(item: Item, t: typeof labels.en | typeof labels.ru) {
  if (item.diagnostic === "stopping-awaiting-terminal") return t.stopping;
  if (!item.generationCurrent) return t.historical;
  if (item.diagnostic === "cancelled") return t.cancelled;
  if (item.diagnostic === "failed") return t.failed;
  if (item.result?.verdict === "rejected") return t.rejected;
  if (item.result?.verdict === "accepted")
    return item.decision?.kind === "finalize" ? t.final : t.accepted;
  if (item.diagnostic === "awaiting-verification") return t.review;
  if (item.decision?.kind === "retry") return t.rework;
  if (item.decision?.kind === "finalize") return t.finalizing;
  if (item.decision?.kind === "review" || item.input?.kind === "child-results")
    return t.review;
  if (item.diagnostic === "waiting-children") return t.waiting;
  if (item.diagnostic === "native-running") return t.running;
  if (
    item.diagnostic === "native-dispatch-uncertain" ||
    item.diagnostic === "awaiting-native-acceptance"
  )
    return t.uncertain;
  if (item.task.status === "queued") return t.queued;
  return item.diagnostic === "settled"
    ? t.settled
    : item.diagnostic === "queued"
      ? t.queued
      : t.pending;
}
function AttemptDiagram({
  data,
  t,
}: {
  data: Activity;
  t: typeof labels.en | typeof labels.ru;
}) {
  const marker = useId();
  const items = data.items.slice(0, 64);
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer text-sm">
        {t.title} · {items.length}/{data.items.length}
      </summary>
      <div className="overflow-x-auto">
        <svg
          role="img"
          aria-label={t.title}
          width="640"
          height={Math.max(100, items.length * 80)}
        >
          <defs>
            <marker
              id={marker}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
            </marker>
          </defs>
          {items.map((item, index) => {
            const source = items.findIndex(
              (candidate) =>
                candidate.execution !== null &&
                candidate.execution.id === item.decision?.sourceExecutionId &&
                candidate.input?.id === item.decision?.sourceInputId,
            );
            if (
              source < 0 ||
              source === index ||
              item.decision?.edgeId === null ||
              item.decision === null
            )
              return null;
            const x = 440 + (index % 8) * 20,
              from = source * 80 + 34,
              to = index * 80 + 34;
            return (
              <path
                key={item.decision.id + ":" + item.input?.id}
                d={`M 400 ${from} H ${x} V ${to} H 400`}
                stroke="currentColor"
                fill="none"
                markerEnd={`url(#${marker})`}
              >
                <title>
                  {item.decision.sourceExecutionId} → {item.execution?.id} ·{" "}
                  {item.decision.edgeId}
                </title>
              </path>
            );
          })}
          {items.map((item, index) => (
            <g
              key={JSON.stringify([
                item.task.id,
                item.execution?.id,
                item.input?.id,
              ])}
              transform={`translate(8,${index * 80 + 4})`}
              className={
                item.generationCurrent
                  ? "text-foreground"
                  : "text-muted-foreground"
              }
            >
              <rect
                width="390"
                height="64"
                rx="6"
                className="fill-background stroke-border"
              />
              <text x="12" y="20" fill="currentColor" className="text-sm">
                {(item.configuredRole?.name ?? item.task.roleId).slice(0, 40)} ·{" "}
                {item.execution
                  ? t.attempt + " " + item.execution.attempt
                  : t.noRun}
              </text>
              <text x="12" y="40" fill="currentColor" className="text-sm">
                {itemStatus(item, t)}
              </text>
              <text x="12" y="55" fill="currentColor" className="text-xs">
                {(item.decision?.nodeId ?? item.task.id).slice(0, 45)}
              </text>
            </g>
          ))}
        </svg>
      </div>
    </details>
  );
}
export function ManagedTeamActivity({ threadId }: { threadId: string }) {
  const language = experimental_useInterfaceLanguage();
  const t = labels[language];
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const [pageCount, setPageCount] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState<{
    threadId: string;
    data: Activity | null;
    error: string | null;
    loading: boolean;
  }>({ threadId, data: null, error: null, loading: true });
  useEffect(() => {
    let disposed = false,
      inFlight = false;
    let controller: AbortController | null = null;
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      controller = new AbortController();
      setState((current) =>
        current.threadId === threadId
          ? { ...current, loading: true }
          : { threadId, data: null, loading: true, error: null },
      );
      try {
        const first = await sdk.experimental_agentTeams.activity({
          threadId,
          limit: 100,
          signal: controller.signal,
        });
        let data = first;
        if (first !== null) {
          const items = [...first.items];
          let cursor = first.nextCursor;
          for (let page = 1; page < pageCount && cursor !== null; page++) {
            const next = await sdk.experimental_agentTeams.activity({
              threadId,
              requestId: first.request.id,
              cursor,
              limit: 100,
              signal: controller.signal,
            });
            if (
              next === null ||
              next.request.id !== first.request.id ||
              next.request.generation !== first.request.generation
            )
              throw new Error(
                language === "ru"
                  ? "Запрос изменился. Обновите просмотр сначала."
                  : "Request changed. Refresh from start.",
              );
            items.push(...next.items);
            cursor = next.nextCursor;
          }
          data = { ...first, items, nextCursor: cursor };
        }
        if (!disposed)
          setState({ threadId, data, error: null, loading: false });
      } catch (failure) {
        if (!disposed)
          setState((current) => ({
            ...current,
            threadId,
            loading: false,
            error: failure instanceof Error ? failure.message : String(failure),
          }));
      } finally {
        inFlight = false;
      }
    };
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 2000);
    const visible = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      disposed = true;
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [sdk, threadId, pageCount, refresh, language]);
  const data = state.threadId === threadId ? state.data : null;
  const error = state.threadId === threadId ? state.error : null;
  return (
    <section className="space-y-3" aria-label={t.title}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{t.title}</h2>
        <button
          type="button"
          className="rounded border border-border px-3 py-2 text-sm"
          onClick={() => {
            setPageCount(1);
            setRefresh((value) => value + 1);
          }}
        >
          {t.refresh}
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-sm">
          {t.stale} {error}
        </p>
      ) : null}
      {data === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          {state.loading ? t.loading : error ? t.stale : t.empty}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{t.scope}</p>
          <p role="status" className="break-all text-sm">
            {t.request}: {data.request.id} · {data.request.status} ·{" "}
            {t.revision}: {data.request.definitionRevision} · {t.generation}:{" "}
            {data.request.generation}
          </p>
          {data.graph ? (
            <details className="space-y-2">
              <summary className="cursor-pointer text-sm">{t.graph}</summary>
              <ul className="space-y-1 text-sm">
                {data.graph.edges.map((edge) => (
                  <li key={edge.id} className="break-all">
                    {edge.fromNodeId} → {edge.toNodeId} · {edge.trigger} ·{" "}
                    {edge.id}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {data.graph ? <AttemptDiagram data={data} t={t} /> : null}
          <ol className="divide-y divide-border">
            {data.items.map((item) => {
              const key = JSON.stringify([
                item.task.id,
                item.execution?.id ?? "",
                item.input?.id ?? "",
              ]);
              const edge = data.graph?.edges.find(
                (candidate) => candidate.id === item.decision?.edgeId,
              );
              return (
                <li
                  key={key}
                  className="space-y-2 py-3"
                  data-team-activity-key={key}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="break-words text-sm font-medium">
                      {item.configuredRole?.name ?? item.task.roleId} ·{" "}
                      {item.execution
                        ? t.attempt + " " + item.execution.attempt
                        : t.noRun}
                    </h3>
                    <span className="text-sm">
                      {edge?.trigger === "rework" ? t.rework + " · " : ""}
                      {itemStatus(item, t)}
                    </span>
                  </div>
                  {edge ? (
                    <p className="break-all text-sm text-muted-foreground">
                      {edge.fromNodeId} → {edge.toNodeId} · {edge.trigger} ·{" "}
                      {t.edge}: {edge.id}
                    </p>
                  ) : item.task.parentTaskId ? (
                    <p className="break-all text-sm text-muted-foreground">
                      {item.task.parentTaskId} → {item.task.id}
                    </p>
                  ) : null}
                  <p className="text-sm text-muted-foreground">
                    {t.configured}:{" "}
                    {item.configuredRole
                      ? item.configuredRole.providerId +
                        " · " +
                        item.configuredRole.model
                      : t.unknown}
                  </p>
                  <details className="space-y-2">
                    <summary className="cursor-pointer text-sm">
                      {t.diagnostics}
                    </summary>
                    <dl className="grid gap-1 break-all text-xs text-muted-foreground">
                      {Object.entries({
                        requestId: data.request.id,
                        requestGeneration: data.request.generation,
                        taskId: item.task.id,
                        taskGeneration: item.task.generation,
                        executionId: item.execution?.id ?? null,
                        attempt: item.execution?.attempt ?? null,
                        inputId: item.input?.id ?? null,
                        nodeId: item.decision?.nodeId ?? null,
                        decisionId: item.decision?.id ?? null,
                        edgeId: item.decision?.edgeId ?? null,
                        sourceExecutionId:
                          item.decision?.sourceExecutionId ?? null,
                        sourceTaskId: item.decision?.sourceTaskId ?? null,
                        sourceInputId: item.decision?.sourceInputId ?? null,
                        sourceResultId: item.decision?.sourceResultId ?? null,
                        providerId: item.native?.providerId ?? null,
                        providerSessionId:
                          item.native?.providerSessionId ?? null,
                        providerRunId: item.native?.providerRunId ?? null,
                        providerThreadId: item.native?.providerThreadId ?? null,
                        dispatchExecutionId:
                          item.native?.dispatchExecutionId ?? null,
                        diagnostic: item.diagnostic,
                        resultVerdict: item.result?.verdict ?? null,
                        capacityState: item.decision?.capacityState ?? null,
                        branchId: item.branch?.id ?? null,
                        branchEpoch: item.branch?.epoch ?? null,
                        currentBranch: item.branch?.current ?? null,
                        stopAckedAt: item.execution?.stopAckedAt ?? null,
                        stopSettledAt: item.execution?.stopSettledAt ?? null,
                      }).map(([name, value]) => (
                        <div key={name}>
                          <dt className="inline font-medium">{name}: </dt>
                          <dd className="inline">
                            {value === null ? t.unknown : String(value)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                    {item.execution ? (
                      <button
                        type="button"
                        className="rounded border border-border px-3 py-2 text-sm"
                        onClick={() =>
                          navigate.toThread(item.execution!.threadId)
                        }
                      >
                        {t.open}
                      </button>
                    ) : null}
                  </details>
                </li>
              );
            })}
          </ol>
          {data.nextCursor !== null && pageCount < 20 ? (
            <button
              type="button"
              className="rounded border border-border px-3 py-2 text-sm disabled:opacity-50"
              disabled={state.loading || error !== null}
              onClick={() => setPageCount((value) => value + 1)}
            >
              {t.more}
            </button>
          ) : null}
          {data.nextCursor !== null && pageCount >= 20 ? (
            <p role="status" className="text-sm">
              {t.pageLimit}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
