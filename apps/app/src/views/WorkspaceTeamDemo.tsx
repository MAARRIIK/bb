import { useEffect, useState } from "react";
import {
  isAgentTeamGraphDefinition,
  type AgentTeamDefinition,
} from "@bb/domain";
import { teamGraphLinks } from "@/components/settings/project-team-graph-draft";
import { statusLabel } from "./WorkspaceTeamRequests";

type Task = {
  node: string;
  role: string;
  parent?: number;
  trail: string[];
  status: "queued" | "running" | "awaiting_review" | "completed" | "failed";
  attempt: number;
};
export type Demo = {
  key: string;
  mode: "idle" | "running" | "paused" | "manual";
  tasks: Task[];
  limited: boolean;
  round: number;
};
type Action =
  | "play"
  | "step"
  | "stop"
  | "reset"
  | { fail: number }
  | { retry: number };

function initial(team: AgentTeamDefinition): Demo {
  const node = isAgentTeamGraphDefinition(team)
    ? team.execution.graph.entryNodeId
    : team.entryRoleId;
  return {
    key: JSON.stringify([team.projectId, team.id, team.revision]),
    mode: "idle",
    limited: false,
    round: 0,
    tasks: [
      { node, role: team.entryRoleId, trail: [], status: "queued", attempt: 1 },
    ],
  };
}
export function finished(demo: Demo) {
  return demo.tasks.every(
    (t) => t.status === "completed" || t.status === "failed",
  );
}
export function demoTransition(
  team: AgentTeamDefinition,
  previous: Demo | null,
  action: Action,
): Demo {
  const base = initial(team);
  const state = previous?.key === base.key ? previous : base;
  if (action === "reset") return { ...base, round: state.round + 1 };
  if (action === "play")
    return finished(state)
      ? { ...base, mode: "running", round: state.round + 1 }
      : { ...state, mode: state.mode === "running" ? "paused" : "running" };
  const tasks = state.tasks.map((t) => ({ ...t }));
  if (action === "stop") {
    for (const task of tasks)
      if (task.status === "running" || task.status === "awaiting_review")
        task.status = "queued";
    return {
      ...state,
      tasks,
      mode: "idle",
      round: state.round + 1,
    };
  }
  if (typeof action === "object" && "retry" in action) {
    const task = tasks[action.retry];
    if (task?.status !== "failed") return state;
    task.attempt++;
    task.status = "queued";
    const retained = tasks.filter(
      (t) => t.parent !== action.retry || t.status !== "queued",
    );
    const indexes = new Map(retained.map((t, i) => [t, i]));
    for (const t of retained) {
      if (t.parent !== undefined) t.parent = indexes.get(tasks[t.parent]!)!;
    }
    return { ...state, tasks: retained };
  }
  const graph = isAgentTeamGraphDefinition(team) ? team.execution.graph : null;
  const limit = Math.min(500, team.limits.maxTasks);
  const failing = typeof action === "object";
  const current = failing
    ? tasks[action.fail]
    : tasks.find((t) => t.status === "awaiting_review");
  let limited = state.limited;
  if (current) {
    if (
      failing &&
      current.status !== "running" &&
      current.status !== "awaiting_review"
    )
      return state;
    current.status = failing ? "failed" : "completed";
    const edges = graph
      ? teamGraphLinks(graph)
      : team.edges.map((e) => ({
          id: e.id,
          from: e.fromRoleId,
          to: e.toRoleId,
          trigger: e.trigger,
        }));
    for (const edge of edges) {
      if (edge.from !== current.node || current.trail.includes(edge.id))
        continue;
      if (
        failing
          ? edge.trigger !== "failure"
          : edge.trigger !== "success" && edge.trigger !== "dispatch"
      )
        continue;
      if (
        graph?.version === 2 &&
        current.node === graph.entryNodeId &&
        current.trail.length
      )
        continue;
      const role = graph
        ? graph.nodes.find((n) => n.id === edge.to)?.roleId
        : edge.to;
      if (!role) continue;
      if (tasks.length >= limit) {
        limited = true;
        break;
      }
      tasks.push({
        node: edge.to,
        role,
        trail: [...current.trail, edge.id],
        parent: tasks.indexOf(current),
        status: "queued",
        attempt: 1,
      });
    }
  } else if (!failing) {
    const active = tasks.find((t) => t.status === "running");
    if (active) active.status = "awaiting_review";
    else
      for (const task of tasks
        .filter((t) => t.status === "queued")
        .slice(0, team.limits.maxConcurrentExecutions))
        task.status = "running";
  }
  const next: Demo = {
    ...state,
    mode: state.mode === "idle" ? "manual" : state.mode,
    tasks,
    limited,
  };
  if (finished(next)) next.mode = "idle";
  return next;
}

export function useTeamDemo(team: AgentTeamDefinition, blocked: boolean) {
  const [saved, set] = useState<Demo | null>(null);
  const key = initial(team).key;
  const demo = !blocked && saved?.key === key ? saved : null;
  if (saved && !demo) set(null);
  useEffect(() => {
    if (demo?.mode !== "running") return;
    const timer = window.setTimeout(
      () =>
        set((old) => (old === demo ? demoTransition(team, old, "step") : old)),
      2200,
    );
    return () => window.clearTimeout(timer);
  }, [demo, team]);
  return {
    demo,
    act: (action: Action) => {
      if (!blocked) set((old) => demoTransition(team, old, action));
    },
    close: () => set(null),
  };
}

export function DemoTasks({
  team,
  mode,
  ru,
  simulation,
}: {
  team: AgentTeamDefinition;
  mode: "builder" | "tasks" | "exchange";
  ru: boolean;
  simulation: ReturnType<typeof useTeamDemo>;
}) {
  const { demo, act, close } = simulation;
  if (!demo) return null;
  const name = (role: string) =>
    team.roles.find((r) => r.id === role)?.name ?? role;
  const exchange = mode === "exchange";
  return (
    <aside
      className={
        mode === "builder"
          ? "workspace-team-queue"
          : "workspace-team-request-tab"
      }
    >
      <header>
        <h2>
          {exchange
            ? ru
              ? "Передачи"
              : "Transfers"
            : ru
              ? "Очередь задач"
              : "Task queue"}
        </h2>
        <button type="button" className="workspace-outline" onClick={close}>
          {ru ? "Выйти из демо" : "Exit demo"}
        </button>
      </header>
      <p className="text-xs text-muted-foreground">
        {ru ? "Демо без вызова моделей" : "Demo without model calls"} ·{" "}
        {demo.tasks.filter((t) => t.status === "completed").length}/
        {demo.tasks.length}
      </p>
      <div className="workspace-queue-progress">
        {demo.tasks.map((t, i) => (
          <i key={i} data-status={t.status} />
        ))}
      </div>
      {demo.limited && (
        <p role="status">
          {ru ? "Достигнут предел задач" : "Task limit reached"}
        </p>
      )}
      {demo.tasks.map((task, i) => {
        const parent =
          task.parent === undefined ? undefined : demo.tasks[task.parent];
        return (
          <div key={i} className="border-b py-3 text-sm">
            <strong>
              {exchange && parent ? name(parent.role) + " → " : ""}
              {name(task.role)}
            </strong>
            <p className="text-xs text-muted-foreground">
              {statusLabel(task.status, ru)} · {ru ? "попытка" : "attempt"}{" "}
              {task.attempt}
            </p>
            {!exchange &&
              (task.status === "running" ||
                task.status === "awaiting_review") && (
                <button
                  type="button"
                  className="workspace-outline mt-2"
                  onClick={() => act({ fail: i })}
                >
                  {ru ? "Имитировать ошибку" : "Simulate failure"}
                </button>
              )}
            {!exchange && task.status === "failed" && (
              <button
                type="button"
                className="workspace-outline mt-2"
                onClick={() => act({ retry: i })}
              >
                {ru ? "Повторить" : "Retry"}
              </button>
            )}
          </div>
        );
      })}
    </aside>
  );
}
