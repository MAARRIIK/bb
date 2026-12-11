import { useId, useRef } from "react";
import type { AgentTeamDefinition } from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import { Input } from "@bb/shared-ui/input";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";
import {
  createControllerTeamGraph,
  replaceTeamGraphLinks,
  teamGraphExecution,
  teamGraphLinks,
  type TeamGraph,
  type TeamGraphExecution,
} from "./project-team-graph-draft";
const limits = [
  ["maxConcurrentStages", "Concurrent stages", "Одновременные этапы", 1, 64],
  ["maxTransitions", "Transitions", "Переходы", 1, 10000],
  ["maxVisitsPerNode", "Visits per node", "Посещения узла", 1, 1000],
  ["maxTraversalsPerEdge", "Traversals per edge", "Проходы по связи", 1, 1000],
  ["maxReworksPerBranch", "Reworks per branch", "Доработки ветки", 0, 1000],
  ["maxControlTurns", "Control turns", "Ходы координатора", 1, 1000],
  ["deadlineMs", "Deadline (ms)", "Срок (мс)", 1, 604800000],
] as const;
const selectClass =
  "w-full min-w-0 rounded-md border border-border bg-background px-2 py-2 text-sm";
export function ProjectTeamGraphEditor({
  team,
  execution,
  disabled,
  onChange,
  roles,
}: {
  team: AgentTeamDefinition;
  roles: readonly Pick<
    AgentTeamDefinition["roles"][number],
    "id" | "name" | "kind"
  >[];
  execution: TeamGraphExecution | null;
  disabled: boolean;
  onChange: (value: TeamGraphExecution | null) => void;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const addNodeRef = useRef<HTMLButtonElement>(null);
  const marker = useId();
  if (execution === null)
    return (
      <section
        className="space-y-2"
        aria-label={ru ? "Граф команды" : "Team graph"}
      >
        <h3 className="text-sm font-medium">
          {ru ? "Граф команды" : "Team graph"}
        </h3>
        <p className="text-sm text-muted-foreground">
          {ru
            ? "Сейчас команда использует ручное делегирование. Для запуска графа в чате назначьте каждой роли аккаунт."
            : "This team uses manual delegation. Assign each role an account to run a graph in chat."}
        </p>
        <Button
          variant="outline"
          disabled={
            disabled ||
            team.edges.length > 0 ||
            !roles.some((role) => role.kind === "worker")
          }
          onClick={() =>
            onChange(
              createControllerTeamGraph({
                entryRoleId: team.entryRoleId,
                roles,
              }),
            )
          }
        >
          {ru ? "Создать граф" : "Create graph"}
        </Button>
      </section>
    );
  const graph = execution.graph;
  const links = teamGraphLinks(graph);
  const columns = Math.min(3, Math.max(1, graph.nodes.length));
  const position = (index: number) => ({
    x: 24 + (index % columns) * 288,
    y: 28 + Math.floor(index / columns) * 144,
  });
  const canvasWidth = columns * 288 + 24;
  const canvasHeight = Math.max(
    180,
    Math.ceil(graph.nodes.length / columns) * 144 + 24,
  );
  const update = (next: TeamGraph) => onChange(teamGraphExecution(next));
  const nodeLabel = (id: string) => {
    const node = graph.nodes.find((item) => item.id === id);
    return (
      (roles.find((role) => role.id === node?.roleId)?.name ?? id) + " · " + id
    );
  };
  return (
    <fieldset
      disabled={disabled}
      className="min-w-0 space-y-4 rounded-md border border-border p-3"
    >
      <legend className="text-sm font-medium">
        {ru ? "Граф команды" : "Team graph"} · v{graph.version}
      </legend>
      <p role="status" className="text-sm text-muted-foreground">
        {ru
          ? "Все изменения сохраняются как новая ревизия. Принятые запросы сохраняют прежний граф. Узлы и связи редактируются с клавиатуры."
          : "Changes save a new revision; accepted requests keep their graph. Nodes and links can be edited with the keyboard."}
      </p>
      <div
        className="overflow-x-auto rounded-xl border border-border bg-muted/20 p-2"
        style={{
          backgroundImage:
            "radial-gradient(var(--border) 1px, transparent 1px)",
          backgroundSize: "20px 20px",
        }}
      >
        <svg
          role="img"
          aria-label={ru ? "Схема графа" : "Graph diagram"}
          width={canvasWidth}
          height={canvasHeight}
          className="text-muted-foreground"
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
          {links.map((link, index) => {
            const from = graph.nodes.findIndex((node) => node.id === link.from),
              to = graph.nodes.findIndex((node) => node.id === link.to);
            if (from < 0 || to < 0) return null;
            const start = position(from),
              end = position(to);
            const sameRow = start.y === end.y;
            const bend = Math.max(start.y, end.y) + 108 + (index % 4) * 8;
            return (
              <g key={link.id}>
                <path
                  d={
                    sameRow && end.x > start.x
                      ? `M ${start.x + 240} ${start.y + 42} H ${end.x - 8}`
                      : `M ${start.x + 120} ${start.y + 84} V ${bend} H ${end.x - 12} V ${end.y + 42} H ${end.x - 2}`
                  }
                  fill="none"
                  stroke="currentColor"
                  markerEnd={`url(#${marker})`}
                />
                <title>
                  {nodeLabel(link.from)} → {nodeLabel(link.to)} · {link.trigger}
                </title>
              </g>
            );
          })}
          {graph.nodes.map((node, index) => (
            <g
              key={node.id}
              transform={`translate(${position(index).x},${position(index).y})`}
            >
              <rect
                width="240"
                height="84"
                rx="12"
                className="fill-background stroke-border"
              />
              <title>{nodeLabel(node.id)}</title>
              <text
                x="16"
                y="32"
                fill="currentColor"
                className="text-sm font-medium"
              >
                {(
                  roles.find((role) => role.id === node.roleId)?.name ?? node.id
                ).slice(0, 24)}
              </text>
              <text x="16" y="60" fill="currentColor" className="text-xs">
                {node.id === graph.entryNodeId
                  ? ru
                    ? "Вход"
                    : "Entry"
                  : ru
                    ? "Этап"
                    : "Stage"}
              </text>
            </g>
          ))}
        </svg>
      </div>
      <label className="block space-y-1 text-sm">
        <span>{ru ? "Входной узел" : "Entry node"}</span>
        <select
          className={selectClass}
          value={graph.entryNodeId}
          onChange={(event) =>
            update({ ...graph, entryNodeId: event.target.value })
          }
        >
          {graph.nodes
            .filter(
              (node) =>
                graph.version === 1 ||
                ("kind" in node && node.kind === "controller"),
            )
            .map((node) => (
              <option key={node.id} value={node.id}>
                {nodeLabel(node.id)}
              </option>
            ))}
        </select>
      </label>
      <div className="space-y-3">
        {graph.nodes.map((node) => (
          <div key={node.id} className="flex flex-wrap items-end gap-2">
            <label className="min-w-0 flex-1 space-y-1 text-sm">
              <span>
                {ru ? "Роль узла" : "Node role"} · {node.id}
              </span>
              <select
                aria-label={(ru ? "Роль узла: " : "Node role: ") + node.id}
                className={selectClass}
                value={node.roleId}
                onChange={(event) =>
                  update(
                    graph.version === 1
                      ? {
                          ...graph,
                          nodes: graph.nodes.map((item) =>
                            item.id === node.id
                              ? { ...item, roleId: event.target.value }
                              : item,
                          ),
                        }
                      : {
                          ...graph,
                          nodes: graph.nodes.map((item) =>
                            item.id === node.id
                              ? { ...item, roleId: event.target.value }
                              : item,
                          ),
                        },
                  )
                }
              >
                {roles
                  .filter(
                    (role) =>
                      graph.version === 1 ||
                      role.kind ===
                        ("kind" in node && node.kind === "controller"
                          ? "orchestrator"
                          : "worker"),
                  )
                  .map((role) => (
                    <option key={role.id} value={role.id}>
                      {role.name} · {role.id}
                    </option>
                  ))}
              </select>
            </label>
            <Button
              variant="outline"
              disabled={
                node.id === graph.entryNodeId ||
                links.some(
                  (link) => link.from === node.id || link.to === node.id,
                ) ||
                graph.joins.some(
                  (join) =>
                    join.nodeId === node.id || join.forkNodeId === node.id,
                )
              }
              onClick={() => {
                update(
                  graph.version === 1
                    ? {
                        ...graph,
                        nodes: graph.nodes.filter(
                          (item) => item.id !== node.id,
                        ),
                      }
                    : {
                        ...graph,
                        nodes: graph.nodes.filter(
                          (item) => item.id !== node.id,
                        ),
                      },
                );
                addNodeRef.current?.focus();
              }}
            >
              {ru ? "Удалить узел" : "Remove node"} · {node.id}
            </Button>
          </div>
        ))}
      </div>
      <Button
        ref={addNodeRef}
        variant="outline"
        disabled={
          graph.nodes.length >= 128 ||
          !roles.some((role) => role.kind === "worker")
        }
        onClick={() => {
          const role = roles.find((item) => item.kind === "worker")!;
          const id = crypto.randomUUID();
          update(
            graph.version === 1
              ? { ...graph, nodes: [...graph.nodes, { id, roleId: role.id }] }
              : {
                  ...graph,
                  nodes: [
                    ...graph.nodes,
                    { id, roleId: role.id, kind: "stage" },
                  ],
                },
          );
        }}
      >
        {ru ? "Добавить узел" : "Add node"}
      </Button>
      <div className="space-y-3">
        {links.map((link) => (
          <fieldset
            key={link.id}
            className="min-w-0 space-y-2 border-t border-border pt-3"
          >
            <legend className="break-all text-xs text-muted-foreground">
              {link.id}
            </legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {(["from", "to"] as const).map((endpoint) => (
                <label key={endpoint} className="block space-y-1 text-sm">
                  <span>
                    {endpoint === "from"
                      ? ru
                        ? "Из узла"
                        : "From node"
                      : ru
                        ? "В узел"
                        : "To node"}
                  </span>
                  <select
                    className={selectClass}
                    value={link[endpoint]}
                    onChange={(event) =>
                      update(
                        replaceTeamGraphLinks(
                          graph,
                          links.map((item) =>
                            item.id === link.id
                              ? { ...item, [endpoint]: event.target.value }
                              : item,
                          ),
                        ),
                      )
                    }
                  >
                    {graph.nodes.map((node) => (
                      <option key={node.id} value={node.id}>
                        {nodeLabel(node.id)}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              <label className="block space-y-1 text-sm">
                <span>{ru ? "Событие перехода" : "Transition trigger"}</span>
                <select
                  className={selectClass}
                  value={link.trigger}
                  onChange={(event) => {
                    const trigger = (
                      ["dispatch", "success", "failure", "rework"] as const
                    ).find((value) => value === event.target.value);
                    if (trigger)
                      update(
                        replaceTeamGraphLinks(
                          graph,
                          links.map((item) =>
                            item.id === link.id ? { ...item, trigger } : item,
                          ),
                        ),
                      );
                  }}
                >
                  {(link.trigger === "dispatch"
                    ? (["dispatch"] as const)
                    : (["success", "failure", "rework"] as const)
                  ).map((trigger) => (
                    <option key={trigger} value={trigger}>
                      {trigger}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <Button
              variant="outline"
              onClick={() =>
                update(
                  replaceTeamGraphLinks(
                    graph,
                    links.filter((item) => item.id !== link.id),
                  ),
                )
              }
            >
              {ru ? "Удалить связь" : "Remove link"} · {link.id}
            </Button>
          </fieldset>
        ))}
      </div>
      <Button
        variant="outline"
        disabled={links.length >= 512 || graph.nodes.length < 2}
        onClick={() =>
          update(
            replaceTeamGraphLinks(graph, [
              ...links,
              {
                id: crypto.randomUUID(),
                from: graph.entryNodeId,
                to: graph.nodes.find((node) => node.id !== graph.entryNodeId)!
                  .id,
                trigger: graph.version === 2 ? "dispatch" : "success",
              },
            ]),
          )
        }
      >
        {ru ? "Добавить связь" : "Add link"}
      </Button>
      <details className="space-y-3">
        <summary className="cursor-pointer text-sm">
          {ru ? "Слияния веток" : "Branch joins"}
        </summary>
        <p className="text-sm text-muted-foreground">
          {ru
            ? "Слияние ждёт все выбранные ветки одного fork-instance. Отмена участника отменяет слияние."
            : "A join waits for all selected branches of one fork-instance. Cancelling a member cancels the join."}
        </p>
        {graph.joins.map((join, index) => (
          <div key={index} className="space-y-2 border-t border-border pt-2">
            {(["forkNodeId", "nodeId"] as const).map((field) => (
              <label key={field} className="block space-y-1 text-sm">
                <span>
                  {field === "nodeId"
                    ? ru
                      ? "Узел слияния"
                      : "Join node"
                    : ru
                      ? "Узел ветвления"
                      : "Fork node"}
                </span>
                <select
                  className={selectClass}
                  value={join[field]}
                  onChange={(event) =>
                    update({
                      ...graph,
                      joins: graph.joins.map((item, i) =>
                        i === index
                          ? { ...item, [field]: event.target.value }
                          : item,
                      ),
                    })
                  }
                >
                  {graph.nodes
                    .filter(
                      (node) => !("kind" in node) || node.kind === "stage",
                    )
                    .map((node) => (
                      <option key={node.id} value={node.id}>
                        {nodeLabel(node.id)}
                      </option>
                    ))}
                </select>
              </label>
            ))}
            <label className="block space-y-1 text-sm">
              <span>{ru ? "Событие ветвления" : "Fork trigger"}</span>
              <select
                className={selectClass}
                value={join.forkTrigger}
                onChange={(event) => {
                  const trigger = (
                    ["success", "failure", "rework"] as const
                  ).find((value) => value === event.target.value);
                  if (trigger)
                    update({
                      ...graph,
                      joins: graph.joins.map((item, i) =>
                        i === index ? { ...item, forkTrigger: trigger } : item,
                      ),
                    });
                }}
              >
                {(["success", "failure", "rework"] as const).map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            <Button
              variant="outline"
              onClick={() =>
                update({
                  ...graph,
                  joins: graph.joins.filter((_, i) => i !== index),
                })
              }
            >
              {ru ? "Удалить слияние" : "Remove join"} · {index + 1}
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          disabled={
            graph.joins.length >= 64 ||
            graph.nodes.filter(
              (node) => !("kind" in node) || node.kind === "stage",
            ).length < 2
          }
          onClick={() => {
            const stages = graph.nodes.filter(
              (node) => !("kind" in node) || node.kind === "stage",
            );
            update({
              ...graph,
              joins: [
                ...graph.joins,
                {
                  nodeId: stages[1]!.id,
                  forkNodeId: stages[0]!.id,
                  forkTrigger: "success",
                  policy: "all-selected-arrivals",
                  correlation: "fork-instance",
                  onMemberCancelled: "cancel",
                  onClosedBranchStop: "conflict",
                },
              ],
            });
          }}
        >
          {ru ? "Добавить слияние" : "Add join"}
        </Button>
      </details>
      <details className="space-y-3">
        <summary className="cursor-pointer text-sm">
          {ru ? "Лимиты графа" : "Graph limits"}
        </summary>
        <div className="grid gap-3 sm:grid-cols-2">
          {limits.map(([key, en, label, min, max]) => (
            <label key={key} className="block space-y-1 text-sm">
              <span>{ru ? label : en}</span>
              <Input
                type="number"
                min={min}
                max={max}
                step={1}
                value={
                  Number.isFinite(graph.limits[key]) ? graph.limits[key] : ""
                }
                onChange={(event) =>
                  update({
                    ...graph,
                    limits: {
                      ...graph.limits,
                      [key]:
                        event.target.value === ""
                          ? Number.NaN
                          : Number(event.target.value),
                    },
                  })
                }
              />
            </label>
          ))}
        </div>
      </details>
      <Button
        variant="outline"
        disabled={"workspacePolicy" in team}
        onClick={() => onChange(null)}
      >
        {ru ? "Удалить граф из черновика" : "Remove graph from draft"}
      </Button>
    </fieldset>
  );
}
