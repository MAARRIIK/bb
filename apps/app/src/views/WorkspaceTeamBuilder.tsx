import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import {
  isAgentTeamGraphDefinition,
  supportsTeamChatDefinition,
  type AgentTeamDefinition,
} from "@bb/domain";
import { Icon } from "@bb/shared-ui/icon";
import { PersistentResponsiveDrawerShell } from "@bb/shared-ui/responsive-overlay";
import { isNonImeKey } from "@bb/shared-ui/lib/ime-keyboard";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { useAtom } from "jotai";
import { createSyncedPreferenceAtom } from "@/lib/ui-preferences/synced-preference-atom";
import { WorkspaceProviderIcon as ProviderIcon } from "./WorkspaceProviderIcon";
import { useSystemProviders } from "@/hooks/queries/system-queries";
import { teamGraphLinks } from "@/components/settings/project-team-graph-draft";
import { routeOrthogonal } from "@/lib/team-graph-routing.js";
import { WorkspaceTeamMemory } from "./WorkspaceTeamMemory";
import {
  RoleActivity,
  WorkspaceTeamMotion,
  routedTasks,
} from "./WorkspaceTeamMotion";
import {
  changeOutcome,
  prepareControllerGraph,
  type Edit,
} from "./WorkspaceTeamLink";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { invalidateProjectAgentTeamQueries } from "@/hooks/cache-owners/agent-team-cache-owner";
import { sdk } from "@/lib/sdk";
import {
  projectAnchor,
  anchorPoint,
  type GraphAnchor,
  type GraphRectangle,
  type GraphPoint,
} from "@/lib/team-graph-routing.js";
import { WorkspaceTeamTaskDraft } from "./WorkspaceTeamTaskDraft";
import {
  useWorkspaceTeamRequests,
  statusLabel,
  WorkspaceTeamQueue,
  WorkspaceTeamRequestTab,
} from "./WorkspaceTeamRequests";

function roleAnchorPoint(rect: GraphRectangle, anchor?: GraphAnchor) {
  const point = anchorPoint(rect, anchor)!;
  const side = anchor?.side ?? "bottom";
  return {
    x: point.x + (side === "left" ? -1 : side === "right" ? 1 : 0),
    y: point.y + (side === "top" ? -1 : side === "bottom" ? 1 : 0),
  };
}

const canvasLayouts = createSyncedPreferenceAtom(
  "experimental_teamCanvasLayouts",
);
function canvasModelName(providerId: string, model: string) {
  const prefix =
    providerId === "codex"
      ? "gpt-"
      : providerId === "claude-code"
        ? "claude-"
        : providerId === "acp-antigravity-acp"
          ? "gemini-"
          : providerId === "acp-kimi-code"
            ? "kimi-"
            : null;
  return prefix && model.startsWith(prefix)
    ? model.slice(prefix.length)
    : model;
}

export function WorkspaceTeamBuilder({
  team,
  projectName,
  ru,
  onBack,
  onEdit,
}: {
  team: AgentTeamDefinition;
  projectName: string;
  ru: boolean;
  onBack: () => void;
  onEdit: (roleId?: string, createRole?: boolean) => void;
}) {
  const marker = useId();
  const [selectedId, select] = useState<string | null>(null);
  const client = useQueryClient();
  const [linkSource, setLinkSource] = useState<string | null>(null);
  const [taskDraftOpen, setTaskDraftOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const editableLinks = !("workspacePolicy" in team);
  const plane = useRef<HTMLDivElement>(null);
  const [linkDrag, setLinkDrag] = useState<{
    roleId: string;
    pointerId: number;
    startX: number;
    startY: number;
    x: number;
    y: number;
    moved: boolean;
    mode: "new" | "start" | "end" | "via";
    origin: GraphPoint;
    revision: number;
  } | null>(null);
  const linkDragRef = useRef<typeof linkDrag>(null);
  const suppressLinkClick = useRef(false);
  const beginLinkDrag = (
    event: PointerEvent<Element>,
    roleId: string,
    mode: NonNullable<typeof linkDrag>["mode"] = "new",
  ) => {
    if (!editableLinks || save.isPending || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const box = plane.current!.getBoundingClientRect();
    const origin = {
      x: (event.clientX - box.left) / scale,
      y: (event.clientY - box.top) / scale,
    };
    linkDragRef.current = {
      mode,
      origin,
      revision: team.revision,
      roleId,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: 0,
      y: 0,
      moved: false,
    };
    suppressLinkClick.current = false;
  };
  const [tab, setTab] = useState<"builder" | "tasks" | "exchange" | "memory">(
    "builder",
  );
  const activity = useWorkspaceTeamRequests(team);
  const page = activity.request ? activity.query.data?.pages[0] : null;
  const live = page?.request.definitionRevision === team.revision ? page : null;
  const providers = useSystemProviders();
  const viewport = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState({ width: 860, height: 570 });
  const [zoom, setZoom] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [layouts, setLayouts] = useAtom(canvasLayouts);
  const [drag, setDrag] = useState<{
    roleId: string;
    pointerId: number;
    clientX: number;
    clientY: number;
    originX: number;
    originY: number;
    x: number;
    y: number;
    scale: number;
  } | null>(null);
  const dragRef = useRef<typeof drag>(null);
  useLayoutEffect(() => {
    if (tab !== "builder") return;
    const element = viewport.current;
    if (!element) return;
    return observeSharedResize(element, {
      read: (entry) => ({
        width: entry?.contentRect.width ?? element.clientWidth,
        height: entry?.contentRect.height ?? element.clientHeight,
      }),
      write: setAvailable,
    });
  }, [tab]);
  const stored = layouts.find(
    (layout) =>
      layout.projectId === team.projectId && layout.teamId === team.id,
  );
  const workers = team.roles.filter((role) => role.id !== team.entryRoleId);
  const defaults = team.roles.map((role) => {
    if (role.id === team.entryRoleId) return { x: 335, y: 20 };
    const index = workers.findIndex((worker) => worker.id === role.id);
    const row = Math.floor(index / 4);
    const columns = Math.min(4, workers.length - row * 4);
    return {
      x: (860 - (columns * 190 + (columns - 1) * 20)) / 2 + (index % 4) * 210,
      y: 200 + row * 180,
    };
  });
  const positions = team.roles.map((role, index) => {
    if (drag?.roleId === role.id) return { x: drag.x, y: drag.y };
    return (
      stored?.roles.find((position) => position.roleId === role.id) ??
      defaults[index]!
    );
  });
  const links = isAgentTeamGraphDefinition(team)
    ? teamGraphLinks(team.execution.graph).map((link) => ({
        id: link.id,
        from: team.execution.graph.nodes.find((node) => node.id === link.from)
          ?.roleId,
        to: team.execution.graph.nodes.find((node) => node.id === link.to)
          ?.roleId,
        trigger: link.trigger,
      }))
    : [
        ...team.edges.map((edge) => ({
          id: edge.id,
          from: edge.fromRoleId,
          to: edge.toRoleId,
          trigger: edge.trigger,
        })),
      ];
  type Geometry = NonNullable<(typeof layouts)[number]["links"]>[number];
  const obstacles = positions.map((p) => ({
    left: p.x + 24,
    right: p.x + 214,
    top: p.y + 24,
    bottom: p.y + 184,
    radius: 10,
  }));
  function anchor(id: string, point: GraphPoint) {
    const rect = obstacles[team.roles.findIndex((r) => r.id === id)];
    const a = rect && projectAnchor(point, rect);
    return a ? { side: a.side, offset: a.offset } : undefined;
  }
  const selected = links.find((e) => e.id === selectedId);
  const active: Edit | null =
    selected?.from &&
    selected.to &&
    (selected.trigger === "success" || selected.trigger === "failure")
      ? {
          id: selected.id,
          from: selected.from,
          to: selected.to,
          trigger: selected.trigger,
        }
      : null;
  const geometry = (id: string): Geometry =>
    stored?.links?.find((g) => g.id === id) ?? { id };
  function storeGeometry(g: Geometry, remove = false) {
    setLayouts((current) => {
      const others = current.filter(
        (l) => l.projectId !== team.projectId || l.teamId !== team.id,
      );
      const previous = current.find(
        (l) => l.projectId === team.projectId && l.teamId === team.id,
      );
      const kept = (previous?.links ?? []).filter(
        (l) => l.id !== g.id && links.some((edge) => edge.id === l.id),
      );
      if (!remove) kept.push(g);
      return [
        ...others.slice(-199),
        {
          projectId: team.projectId,
          teamId: team.id,
          roles: previous?.roles ?? [],
          links: kept,
        },
      ];
    });
  }
  const save = useMutation({
    mutationFn: async ({
      edit,
      base,
    }: {
      edit: Edit;
      base: AgentTeamDefinition;
      shape?: Geometry;
    }) =>
      sdk.experimental_agentTeams.save({
        projectId: base.projectId,
        expectedRevision: base.revision,
        definition: changeOutcome(base, edit),
      }),
    onSuccess: async (_, { edit, shape, base }) => {
      if (base.id === team.id && base.projectId === team.projectId) {
        if (shape || edit.remove)
          storeGeometry(shape ?? { id: edit.id }, edit.remove);
        select(edit.remove ? null : edit.id);
      }
      await invalidateProjectAgentTeamQueries(client, base.projectId);
    },
    onError: (_, { base }) => {
      void invalidateProjectAgentTeamQueries(client, base.projectId);
    },
    meta: { showErrorToast: false },
  });
  function connect(
    from: string,
    to: string,
    origin?: GraphPoint,
    end?: GraphPoint,
  ) {
    if (from === to || save.isPending) return;
    const existing = links.find(
      (l) => l.from === from && l.to === to && l.trigger === "success",
    );
    if (existing) {
      select(existing.id);
      return;
    }
    const id = crypto.randomUUID();
    save.mutate({
      base: team,
      edit: { id, from, to, trigger: "success" },
      shape: {
        id,
        start: origin && anchor(from, origin),
        end: end && anchor(to, end),
      },
    });
  }
  const routes = links.flatMap((link) => {
    const a = team.roles.findIndex((role) => role.id === link.from),
      b = team.roles.findIndex((role) => role.id === link.to);
    if (a < 0 || b < 0) return [];
    const shape = geometry(link.id);
    const start = roleAnchorPoint(obstacles[a]!, shape.start);
    const end = roleAnchorPoint(obstacles[b]!, shape.end ?? { side: "top" });
    const via =
      link.id === selectedId && linkDrag?.mode === "via"
        ? { x: linkDrag.x, y: linkDrag.y }
        : shape.via;
    const route = routeOrthogonal({
      start,
      end,
      fromSide: shape.start?.side ?? "bottom",
      toSide: shape.end?.side ?? "top",
      obstacles,
      via,
    });
    return route.valid ? [{ ...link, route, start, end }] : [];
  });
  const width = Math.max(
    884,
    ...positions.map((position) => position.x + 234),
    ...routes.map((link) => link.route.bounds.width),
  );
  const height = Math.max(
    594,
    ...positions.map((position) => position.y + 204),
    ...routes.map((link) => link.route.bounds.height),
  );
  const compact = available.width > 0 && available.width < 480;
  const fitted = Math.max(
    compact ? Math.min(1, Math.max(0.7, (available.width - 16) / 190)) : 0.2,
    Math.min(1, available.width / width, (available.height - 5) / height),
  );
  const scale = drag?.scale ?? zoom ?? fitted;
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !compact || zoom !== null || tab !== "builder") return;
    const entry = element.querySelector<HTMLElement>(
      '[data-entry-role="true"]',
    );
    if (!entry) return;
    element.scrollLeft = Math.max(
      0,
      (entry.offsetLeft + entry.offsetWidth / 2) * fitted - available.width / 2,
    );
    element.scrollTop = Math.max(0, entry.offsetTop * fitted - 12);
  }, [compact, fitted, available.width, zoom, tab, team.id, team.entryRoleId]);
  function dropIndex(point: GraphPoint) {
    const contains = (rect: GraphRectangle, margin: number) =>
      point.x >= rect.left - margin &&
      point.x <= rect.right + margin &&
      point.y >= rect.top - margin &&
      point.y <= rect.bottom + margin;
    const direct = obstacles.findIndex((rect) => contains(rect, 0));
    return direct >= 0
      ? direct
      : obstacles.findIndex((rect) => contains(rect, 14 / scale));
  }
  const editingRoute = routes.find((link) => link.id === selectedId);
  function previewPath(gesture: NonNullable<typeof linkDrag>) {
    const originIndex = team.roles.findIndex(
      (role) => role.id === gesture.roleId,
    );
    const rect = obstacles[originIndex];
    if (!rect) return "";
    const fixed = gesture.mode === "new" ? undefined : editingRoute;
    const shape = fixed ? geometry(fixed.id) : undefined;
    const target = obstacles[dropIndex(gesture)];
    const drop = target && projectAnchor(gesture, target);
    const endpoint = target && drop ? roleAnchorPoint(target, drop) : gesture;
    const start = projectAnchor(gesture.origin, rect);
    const reverse = gesture.mode === "start";
    return routeOrthogonal({
      start: reverse
        ? endpoint
        : (fixed?.start ?? roleAnchorPoint(rect, start ?? undefined)),
      end: reverse && fixed ? fixed.end : endpoint,
      fromSide: reverse
        ? (drop?.side ?? shape?.start?.side)
        : fixed
          ? shape?.start?.side
          : start?.side,
      toSide: reverse ? shape?.end?.side : (drop?.side ?? shape?.end?.side),
      obstacles,
      via: shape?.via,
    }).path;
  }
  const savePositions = (roleId: string, x: number, y: number) => {
    const roles = team.roles.map((role, index) => ({
      roleId: role.id,
      ...(role.id === roleId ? { x, y } : positions[index]!),
    }));
    setLayouts((current) => [
      ...current
        .filter(
          (layout) =>
            layout.projectId !== team.projectId || layout.teamId !== team.id,
        )
        .slice(-199),
      {
        ...current.find(
          (l) => l.projectId === team.projectId && l.teamId === team.id,
        ),
        projectId: team.projectId,
        teamId: team.id,
        roles,
      },
    ]);
  };
  const conversion = prepareControllerGraph(team);
  const convert = useMutation({
    mutationFn: async (base: AgentTeamDefinition) => {
      const plan = prepareControllerGraph(base);
      if (!plan) throw Error("Invalid graph");
      return sdk.experimental_agentTeams.save({
        projectId: base.projectId,
        expectedRevision: base.revision,
        definition: plan.definition,
      });
    },
    onSettled: (_, __, base) =>
      invalidateProjectAgentTeamQueries(client, base.projectId),
  });
  const graphOnly = !supportsTeamChatDefinition(team);
  const controller = !graphOnly && isAgentTeamGraphDefinition(team);
  const delegationOff =
    team.limits.maxDepth === 0 ||
    team.limits.maxTasks < 2 ||
    !team.roles.find((role) => role.id === team.entryRoleId)?.delegation
      .enabled;
  const unavailable = graphOnly
    ? ru
      ? "Нужны аккаунты ролей, один выход оркестратора, минимум две задачи и глубина от 1. Отключите ручное делегирование оркестратора."
      : "Check role accounts, one controller dispatch, at least two tasks, depth ≥ 1 and disabled manual coordinator delegation."
    : controller
      ? ru
        ? "Граф доступен в чате"
        : "Graph available in chat"
      : delegationOff
        ? ru
          ? "В чате работает только оркестратор. Делегирование отключено."
          : "Only the coordinator can work in chat. Delegation is disabled."
        : ru
          ? "Команду можно использовать в диалоге через ручное делегирование."
          : "Use the team in a conversation with manual delegation.";
  return (
    <section
      className="workspace-team-builder"
      onPointerMove={(event) => {
        const gesture = linkDragRef.current;
        const box = plane.current?.getBoundingClientRect();
        if (!gesture || gesture.pointerId !== event.pointerId || !box) return;
        const moved =
          gesture.moved ||
          Math.hypot(
            event.clientX - gesture.startX,
            event.clientY - gesture.startY,
          ) >= 4;
        const next = {
          ...gesture,
          moved,
          x: (event.clientX - box.left) / scale,
          y: (event.clientY - box.top) / scale,
        };
        linkDragRef.current = next;
        if (moved) {
          setLinkDrag(next);
          if (gesture.mode === "new") setLinkSource(gesture.roleId);
        }
      }}
      onPointerUp={(event) => {
        const gesture = linkDragRef.current;
        if (!gesture || gesture.pointerId !== event.pointerId) return;
        linkDragRef.current = null;
        setLinkDrag(null);
        setLinkSource(null);
        if (!gesture.moved || gesture.revision !== team.revision) return;
        const box = plane.current!.getBoundingClientRect();
        const point = {
          x: (event.clientX - box.left) / scale,
          y: (event.clientY - box.top) / scale,
        };
        if (gesture.mode === "via") {
          if (
            active &&
            routes.find((l) => l.id === active.id)?.route.viaApplied &&
            point.x >= 0 &&
            point.y >= 0 &&
            point.x <= 10000 &&
            point.y <= 10000
          )
            storeGeometry({ ...geometry(active.id), via: point });
          return;
        }
        suppressLinkClick.current = true;
        const target =
          document
            .elementFromPoint(event.clientX, event.clientY)
            ?.closest<HTMLElement>("[data-team-role-id]")?.dataset.teamRoleId ??
          team.roles[dropIndex(point)]?.id;
        if (!target || !team.roles.some((r) => r.id === target)) return;
        if (gesture.mode === "new")
          connect(gesture.roleId, target, gesture.origin, point);
        else if (active) {
          const start = gesture.mode === "start";
          const edit = {
            ...active,
            ...(start ? { from: target } : { to: target }),
          };
          if (edit.from === edit.to) return;
          const shape = {
            ...geometry(edit.id),
            [gesture.mode]: anchor(target, point),
          };
          if (edit.from === active.from && edit.to === active.to)
            storeGeometry(shape);
          else save.mutate({ base: team, edit, shape });
        }
      }}
      onPointerCancel={() => {
        linkDragRef.current = null;
        setLinkDrag(null);
        setLinkSource(null);
      }}
      onKeyDown={(event) => {
        if (
          isNonImeKey(event, "Escape") &&
          (linkSource || selectedId || linkDragRef.current)
        ) {
          select(null);
          setLinkSource(null);
          linkDragRef.current = null;
          setLinkDrag(null);
          event.stopPropagation();
        }
      }}
    >
      <header className="workspace-team-top">
        <button type="button" className="workspace-plain" onClick={onBack}>
          {ru ? "← Команды" : "← Teams"}
        </button>
        <div>
          <h1 className="text-2xl">{team.name}</h1>
          <p>
            {projectName} · {team.roles.length} {ru ? "ролей" : "roles"}
          </p>
        </div>
        <div className="workspace-team-controls">
          <button
            type="button"
            className="workspace-outline"
            onClick={() => onEdit()}
          >
            {ru ? "Параллельно до " : "Parallel up to "}
            {team.limits.maxConcurrentExecutions}
          </button>
          {conversion && (
            <details key={team.id + ":" + team.revision}>
              <summary>{ru ? "Подготовить граф" : "Prepare graph"}</summary>
              <p>
                {ru
                  ? "Стрелка от оркестратора станет командой запуска. Для отсутствующих исходов добавится возврат к оркестратору. Новых стрелок — "
                  : "The coordinator edge will dispatch work. Missing outcomes will return to the coordinator. Added edges — "}
                {conversion.added.length}
              </p>
              <button
                type="button"
                className="workspace-outline"
                disabled={save.isPending || convert.isPending}
                onClick={() => convert.mutate(team)}
              >
                {ru ? "Сохранить граф" : "Save graph"}
              </button>
            </details>
          )}
          <span title={graphOnly ? unavailable : undefined}>
            <button
              type="button"
              className="workspace-primary"
              disabled={graphOnly}
              onClick={() => setTaskDraftOpen(true)}
            >
              <Icon name="Play" className="size-4" />
              {graphOnly
                ? ru
                  ? "Запустить"
                  : "Run"
                : ru
                  ? "Подготовить запуск"
                  : "Prepare run"}
            </button>
          </span>
          <button
            type="button"
            className="workspace-outline"
            disabled
            title={unavailable}
          >
            {ru ? "Шаг" : "Step"}
          </button>
          <button
            type="button"
            className="workspace-outline"
            disabled
            title={unavailable}
          >
            {ru ? "Сбросить задачи" : "Reset tasks"}
          </button>
          <button
            type="button"
            className="workspace-outline workspace-round"
            disabled={!activity.stopRequest}
            onClick={activity.stopRequest}
            aria-label={
              ru ? "Остановить выбранный запуск" : "Stop selected run"
            }
            aria-description={
              activity.stopRequest
                ? activity.selected?.displayTitle
                : ru
                  ? "Выберите диалог с активным запросом команды"
                  : "Choose a conversation with a running team request"
            }
          >
            <Icon name="Square" className="size-4" />
          </button>
          <button
            type="button"
            className="workspace-outline workspace-round"
            onClick={() => onEdit()}
            aria-label={ru ? "Настройки команды" : "Team settings"}
          >
            <Icon name="Settings" className="size-4" />
          </button>
        </div>
      </header>
      {activity.stopFailed ? (
        <p role="alert">
          {ru
            ? "Не удалось остановить запрос. Проверьте текущий запуск в диалоге."
            : "Could not stop the request. Check the current run in the conversation."}
        </p>
      ) : null}
      <div className="workspace-team-tabs">
        {(["builder", "tasks", "exchange", "memory"] as const).map((value) => (
          <button
            type="button"
            key={value}
            className={tab === value ? "workspace-outline" : "workspace-plain"}
            aria-current={tab === value ? "page" : undefined}
            onClick={() => {
              dragRef.current = null;
              setDrag(null);
              setLinkSource(null);
              linkDragRef.current = null;
              setLinkDrag(null);
              select(null);
              setTab(value);
            }}
          >
            {
              {
                builder: ru ? "Конструктор" : "Builder",
                tasks: ru ? "Задачи" : "Tasks",
                exchange: ru ? "Обмен" : "Exchange",
                memory: ru ? "Память" : "Memory",
              }[value]
            }
          </button>
        ))}
        <span>
          {activity.request
            ? (ru ? "запрос: " : "request: ") + activity.request.status
            : ru
              ? "нет данных выполнения"
              : "execution unavailable"}
        </span>
      </div>
      {tab === "builder" ? (
        <div
          className={
            expanded
              ? "workspace-builder-layout workspace-builder-expanded"
              : "workspace-builder-layout"
          }
        >
          <div className="workspace-graph-wrap">
            <div className="workspace-graph-toolbar">
              <button
                type="button"
                className="workspace-primary"
                onClick={() => onEdit(undefined, true)}
                disabled={"workspacePolicy" in team || team.roles.length >= 64}
              >
                {ru ? "＋ Добавить роль" : "+ Add role"}
              </button>
              <small title={unavailable}>
                {graphOnly
                  ? ru
                    ? "Черновик · запуск со стрелками недоступен"
                    : "Draft · graph execution unavailable"
                  : controller
                    ? ru
                      ? "Граф доступен в чате"
                      : "Graph available in chat"
                    : delegationOff
                      ? ru
                        ? "Делегирование отключено"
                        : "Delegation disabled"
                      : ru
                        ? "Ручное делегирование в чате"
                        : "Manual delegation in chat"}
              </small>
              <div className="workspace-segmented" title={unavailable}>
                <button type="button" disabled>
                  {ru ? "Через оркестратора" : "Through coordinator"}
                </button>
                <button type="button" disabled>
                  {ru ? "Свободный обмен" : "Free exchange"}
                </button>
              </div>
            </div>
            <div
              ref={viewport}
              className="workspace-graph-viewport"
              tabIndex={0}
              aria-label={
                ru
                  ? "Конструктор команды · прокрутите для просмотра всех ролей"
                  : "Team builder · scroll to see all roles"
              }
            >
              <div
                style={{
                  width: width * scale,
                  height: height * scale,
                  margin: 0,
                }}
              >
                <div
                  className="workspace-graph-plane"
                  ref={plane}
                  style={{ width, height, transform: `scale(${scale})` }}
                >
                  <svg
                    className="workspace-graph-edges"
                    width={width}
                    height={height}
                    aria-label={ru ? "Связи ролей" : "Role connections"}
                  >
                    <defs>
                      <marker
                        id={marker}
                        markerWidth="8"
                        markerHeight="8"
                        refX="8"
                        refY="4"
                        orient="auto"
                        markerUnits="userSpaceOnUse"
                      >
                        <path d="M0 0 L8 4 L0 8 Z" fill="currentColor" />
                      </marker>
                    </defs>
                    {routes.map((link) => {
                      return (
                        <g key={link.id} data-selected={link.id === selectedId}>
                          <path
                            className="workspace-graph-link-hit"
                            d={link.route.path}
                            fill="none"
                            stroke="transparent"
                            strokeWidth={16}
                            role="button"
                            tabIndex={0}
                            aria-label={
                              (ru ? "Связь " : "Connection ") +
                              team.roles.find((role) => role.id === link.from)
                                ?.name +
                              " → " +
                              team.roles.find((role) => role.id === link.to)
                                ?.name
                            }
                            onClick={() =>
                              editableLinks ? select(link.id) : onEdit()
                            }
                            onKeyDown={(event) => {
                              if (
                                isNonImeKey(event, "Enter") ||
                                isNonImeKey(event, " ")
                              ) {
                                event.preventDefault();
                                editableLinks ? select(link.id) : onEdit();
                              }
                            }}
                          />
                          <path
                            className="workspace-edge-stroke"
                            d={link.route.path}
                            fill="none"
                            stroke="currentColor"
                            strokeDasharray={
                              link.trigger === "failure" ? "5 4" : undefined
                            }
                            markerEnd={`url(#${marker})`}
                          >
                            <title>{link.trigger}</title>
                          </path>
                          {routedTasks(
                            live,
                            team.revision,
                            link.id,
                            link.to,
                          ).map((item) => (
                            <WorkspaceTeamMotion
                              key={JSON.stringify([
                                live?.request.id,
                                live?.request.generation,
                                item.task.id,
                                item.task.generation,
                                item.decision?.id,
                              ])}
                              item={item}
                              path={link.route.path}
                              routeLength={link.route.points.reduce(
                                (length, point, index, points) => {
                                  const previous = points[index - 1];
                                  return previous
                                    ? length +
                                        Math.hypot(
                                          point.x - previous.x,
                                          point.y - previous.y,
                                        )
                                    : length;
                                },
                                0,
                              )}
                              scale={scale}
                              paused={live?.request.status === "paused"}
                            />
                          ))}
                        </g>
                      );
                    })}
                    {linkDrag && linkDrag.mode !== "via" && (
                      <path
                        data-team-link-preview=""
                        d={previewPath(linkDrag)}
                        fill="none"
                        stroke="currentColor"
                        strokeDasharray="5 4"
                      />
                    )}
                  </svg>
                  {active &&
                    editableLinks &&
                    routes
                      .filter((l) => l.id === active.id)
                      .map((l) =>
                        (["start", "end", "via"] as const).map((mode) => {
                          const point = mode === "via" ? l.route.bend : l[mode];
                          if (!point) return null;
                          return (
                            <button
                              type="button"
                              key={mode}
                              className="workspace-edge-handle"
                              aria-label={
                                mode === "via"
                                  ? ru
                                    ? "Изгиб"
                                    : "Bend"
                                  : mode === "start"
                                    ? ru
                                      ? "Начало"
                                      : "Start"
                                    : ru
                                      ? "Конец"
                                      : "End"
                              }
                              style={{ left: point.x, top: point.y }}
                              onPointerDown={(e) =>
                                beginLinkDrag(
                                  e,
                                  mode === "start" ? active.from : active.to,
                                  mode,
                                )
                              }
                              onKeyDown={(e) => {
                                if (mode !== "via") return;
                                if (e.key === "Delete") {
                                  storeGeometry({
                                    ...geometry(active.id),
                                    via: undefined,
                                  });
                                  return;
                                }
                                if (
                                  ![
                                    "ArrowUp",
                                    "ArrowDown",
                                    "ArrowLeft",
                                    "ArrowRight",
                                  ].includes(e.key)
                                )
                                  return;
                                e.preventDefault();
                                const via = {
                                  x:
                                    point.x +
                                    (e.key === "ArrowLeft"
                                      ? -5
                                      : e.key === "ArrowRight"
                                        ? 5
                                        : 0),
                                  y:
                                    point.y +
                                    (e.key === "ArrowUp"
                                      ? -5
                                      : e.key === "ArrowDown"
                                        ? 5
                                        : 0),
                                };
                                if (
                                  via.x >= 0 &&
                                  via.y >= 0 &&
                                  via.x <= 10000 &&
                                  via.y <= 10000 &&
                                  !obstacles.some(
                                    (o) =>
                                      via.x >= o.left &&
                                      via.x <= o.right &&
                                      via.y >= o.top &&
                                      via.y <= o.bottom,
                                  )
                                )
                                  storeGeometry({
                                    ...geometry(active.id),
                                    via,
                                  });
                              }}
                            />
                          );
                        }),
                      )}

                  {team.roles.map((role, index) => (
                    <article
                      key={role.id}
                      className="workspace-role-node"
                      data-entry-role={role.id === team.entryRoleId}
                      data-team-role-id={role.id}
                      onPointerDownCapture={(event) => {
                        if (
                          event.target instanceof Element &&
                          event.target.closest("button")
                        )
                          return;
                        const box = event.currentTarget.getBoundingClientRect();
                        if (
                          box.width > 0 &&
                          box.height > 0 &&
                          Math.min(
                            event.clientX - box.left,
                            box.right - event.clientX,
                            event.clientY - box.top,
                            box.bottom - event.clientY,
                          ) <= 8
                        )
                          beginLinkDrag(event, role.id);
                      }}
                      style={{
                        left: positions[index]!.x + 24,
                        top: positions[index]!.y + 24,
                      }}
                    >
                      {editableLinks ? (
                        <>
                          <button
                            className="workspace-role-port workspace-role-input"
                            type="button"
                            aria-label={
                              (ru ? "Вход роли " : "Role input ") + role.name
                            }
                            disabled={!linkSource || linkSource === role.id}
                            onClick={() => {
                              if (linkSource && linkSource !== role.id) {
                                connect(linkSource, role.id);
                                setLinkSource(null);
                              }
                            }}
                          />
                          <button
                            className="workspace-role-port workspace-role-output"
                            type="button"
                            aria-label={
                              (ru ? "Связать роль " : "Connect role ") +
                              role.name
                            }
                            aria-pressed={linkSource === role.id}
                            onPointerDown={(event) =>
                              beginLinkDrag(event, role.id)
                            }
                            onClick={() => {
                              if (suppressLinkClick.current) {
                                suppressLinkClick.current = false;
                                return;
                              }
                              setLinkSource((current) =>
                                current === role.id ? null : role.id,
                              );
                            }}
                          />
                        </>
                      ) : null}
                      <div
                        className="workspace-node-head"
                        tabIndex={0}
                        aria-label={
                          (ru ? "Переместить роль " : "Move role ") + role.name
                        }
                        onKeyDown={(event) => {
                          if (
                            event.target !== event.currentTarget ||
                            ![
                              "ArrowLeft",
                              "ArrowRight",
                              "ArrowUp",
                              "ArrowDown",
                            ].includes(event.key)
                          )
                            return;
                          event.preventDefault();
                          const position = positions[index]!;
                          const step = event.shiftKey ? 20 : 5;
                          savePositions(
                            role.id,
                            Math.max(
                              0,
                              Math.min(
                                10000,
                                position.x +
                                  (event.key === "ArrowLeft"
                                    ? -step
                                    : event.key === "ArrowRight"
                                      ? step
                                      : 0),
                              ),
                            ),
                            Math.max(
                              0,
                              Math.min(
                                10000,
                                position.y +
                                  (event.key === "ArrowUp"
                                    ? -step
                                    : event.key === "ArrowDown"
                                      ? step
                                      : 0),
                              ),
                            ),
                          );
                        }}
                        onPointerDown={(event) => {
                          if (
                            event.button !== 0 ||
                            (event.target instanceof Element &&
                              event.target.closest("button"))
                          )
                            return;
                          event.preventDefault();
                          event.currentTarget.focus({ preventScroll: true });
                          event.currentTarget.setPointerCapture(
                            event.pointerId,
                          );
                          const position = positions[index]!;
                          const next = {
                            roleId: role.id,
                            pointerId: event.pointerId,
                            clientX: event.clientX,
                            clientY: event.clientY,
                            originX: position.x,
                            originY: position.y,
                            x: position.x,
                            y: position.y,
                            scale,
                          };
                          dragRef.current = next;
                          setDrag(next);
                        }}
                        onPointerMove={(event) => {
                          const active = dragRef.current;
                          if (!active || active.pointerId !== event.pointerId)
                            return;
                          const next = {
                            ...active,
                            x: Math.max(
                              0,
                              Math.min(
                                10000,
                                active.originX +
                                  (event.clientX - active.clientX) /
                                    active.scale,
                              ),
                            ),
                            y: Math.max(
                              0,
                              Math.min(
                                10000,
                                active.originY +
                                  (event.clientY - active.clientY) /
                                    active.scale,
                              ),
                            ),
                          };
                          dragRef.current = next;
                          setDrag(next);
                        }}
                        onPointerUp={(event) => {
                          const active = dragRef.current;
                          if (!active || active.pointerId !== event.pointerId)
                            return;
                          savePositions(
                            active.roleId,
                            Math.max(
                              0,
                              Math.min(
                                10000,
                                active.originX +
                                  (event.clientX - active.clientX) /
                                    active.scale,
                              ),
                            ),
                            Math.max(
                              0,
                              Math.min(
                                10000,
                                active.originY +
                                  (event.clientY - active.clientY) /
                                    active.scale,
                              ),
                            ),
                          );
                          dragRef.current = null;
                          setDrag(null);
                          event.currentTarget.releasePointerCapture(
                            event.pointerId,
                          );
                        }}
                        onPointerCancel={() => {
                          dragRef.current = null;
                          setDrag(null);
                        }}
                      >
                        <ProviderIcon
                          providerKind="agent"
                          provider={
                            providers.data?.find(
                              (provider) => provider.id === role.providerId,
                            ) ?? {
                              id: role.providerId,
                              icon: "Code",
                              logoUrl: null,
                            }
                          }
                          className="size-5"
                        />
                        <h2 className="text-sm">{role.name}</h2>
                        <button
                          type="button"
                          onClick={() => onEdit(role.id)}
                          aria-label={
                            (ru ? "Настройки роли " : "Role settings ") +
                            role.name
                          }
                        >
                          ⋯
                        </button>
                      </div>
                      <RoleActivity page={live} roleId={role.id} />
                      <div className="workspace-role-state">
                        {statusLabel(
                          live?.items.find(
                            (i) =>
                              i.generationCurrent && i.task.roleId === role.id,
                          )?.task.status ??
                            (live ? "waiting" : ru ? "нет данных" : "no data"),
                          ru,
                        )}
                      </div>
                      <div className="workspace-node-meta">
                        <div>
                          <span>{ru ? "Модель" : "Model"}</span>
                          <button
                            type="button"
                            onClick={() => onEdit(role.id)}
                            title={role.model}
                          >
                            {canvasModelName(role.providerId, role.model)}
                          </button>
                        </div>
                        <div>
                          <span>{ru ? "Права" : "Permissions"}</span>
                          <span>
                            {role.permissionMode === "accept-edits"
                              ? ru
                                ? "Подтверждать правки"
                                : "Approve edits"
                              : role.permissionMode === "auto"
                                ? ru
                                  ? "Автоматически"
                                  : "Automatic"
                                : ru
                                  ? "Полный доступ"
                                  : "Full access"}
                          </span>
                        </div>
                      </div>
                      <div className="workspace-node-account">
                        {role.accountBindingId
                          ? ru
                            ? "Аккаунт привязан"
                            : "Bound account"
                          : ru
                            ? "Без привязки аккаунта"
                            : "No bound account"}
                      </div>
                    </article>
                  ))}
                </div>
              </div>
            </div>
            <div className="workspace-graph-bottom">
              <div>
                <button
                  type="button"
                  className="workspace-outline"
                  aria-label={ru ? "Уменьшить" : "Zoom out"}
                  onClick={() => setZoom(Math.max(0.2, scale - 0.1))}
                >
                  −
                </button>
                <button
                  type="button"
                  className="workspace-outline"
                  onClick={() => setZoom(null)}
                >
                  {ru ? "Авто" : "Fit"}
                </button>
                <span>
                  {Math.round(scale * 100)}%
                  {zoom === null ? (ru ? " · авто" : " · fit") : ""}
                </span>
                <button
                  type="button"
                  className="workspace-outline"
                  aria-label={ru ? "Увеличить" : "Zoom in"}
                  onClick={() => setZoom(Math.min(2, scale + 0.1))}
                >
                  +
                </button>
                <button
                  type="button"
                  className="workspace-outline"
                  aria-label={ru ? "Развернуть конструктор" : "Expand builder"}
                  onClick={() => setExpanded((value) => !value)}
                >
                  <Icon
                    name={expanded ? "Minimize2" : "Maximize2"}
                    className="size-4"
                  />
                </button>
              </div>
              <div>
                <button
                  type="button"
                  className="workspace-outline"
                  onClick={() => {
                    setLayouts((current) =>
                      current.map((layout) =>
                        layout.projectId === team.projectId &&
                        layout.teamId === team.id
                          ? { ...layout, roles: [] }
                          : layout,
                      ),
                    );
                    setZoom(null);
                  }}
                >
                  {ru ? "Упорядочить" : "Arrange"}
                </button>
                {save.isError && (
                  <span role="alert">
                    {ru
                      ? "Связь не сохранена. Проверьте направление и версию команды."
                      : "Connection not saved. Check direction and team revision."}
                    <button type="button" onClick={() => save.reset()}>
                      ×
                    </button>
                  </span>
                )}
                {selected && (
                  <>
                    {active && editableLinks && (
                      <>
                        {(["success", "failure"] as const).map((trigger) => (
                          <button
                            type="button"
                            key={trigger}
                            className="workspace-outline"
                            disabled={save.isPending}
                            aria-pressed={trigger === active.trigger}
                            onClick={() => {
                              if (trigger !== active.trigger)
                                save.mutate({
                                  base: team,
                                  edit: { ...active, trigger },
                                });
                            }}
                          >
                            {trigger === "success"
                              ? ru
                                ? "После успеха"
                                : "On success"
                              : ru
                                ? "При ошибке"
                                : "On failure"}
                          </button>
                        ))}
                        <button
                          type="button"
                          className="workspace-outline"
                          disabled={save.isPending}
                          onClick={() =>
                            save.mutate({
                              base: team,
                              edit: { ...active, remove: true },
                            })
                          }
                        >
                          {ru ? "Удалить связь" : "Delete connection"}
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      aria-label={ru ? "Снять выделение" : "Deselect"}
                      onClick={() => select(null)}
                    >
                      ×
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="workspace-outline"
                  aria-label={ru ? "Помощь по связям" : "Connection help"}
                  style={{
                    width: 28,
                    height: 28,
                    padding: 0,
                    borderRadius: "50%",
                  }}
                  onClick={() => {
                    setLinkSource(null);
                    setHelpOpen(true);
                  }}
                >
                  ?
                </button>
              </div>
            </div>
          </div>
          <WorkspaceTeamQueue
            state={activity}
            ru={ru}
            onNewTask={() => setTaskDraftOpen(true)}
          />
        </div>
      ) : tab !== "memory" ? (
        <WorkspaceTeamRequestTab
          state={activity}
          ru={ru}
          tab={tab}
          onNewTask={() => setTaskDraftOpen(true)}
        />
      ) : null}
      <div hidden={tab !== "memory"}>
        <WorkspaceTeamMemory
          team={team}
          projectName={projectName}
          ru={ru}
          enabled={tab === "memory"}
        />
      </div>
      {linkSource && !linkDrag ? (
        <p role="status">
          {ru
            ? "Выберите вход другой роли. Escape — отменить."
            : "Select another role's input. Escape to cancel."}
          <button
            className="workspace-plain"
            type="button"
            onClick={() => setLinkSource(null)}
          >
            {ru ? "Отмена" : "Cancel"}
          </button>
        </p>
      ) : null}
      {taskDraftOpen ? (
        <WorkspaceTeamTaskDraft
          team={team}
          ru={ru}
          onClose={() => setTaskDraftOpen(false)}
        />
      ) : null}
      <PersistentResponsiveDrawerShell
        desktopCentered
        open={helpOpen}
        onOpenChange={setHelpOpen}
        srLabel={ru ? "Связи ролей" : "Role connections"}
        contentClassName="mx-auto workspace-account-dialog-shell"
      >
        <div className="workspace-account-dialog">
          <button
            type="button"
            className="workspace-dialog-close"
            aria-label={ru ? "Закрыть" : "Close"}
            onClick={() => setHelpOpen(false)}
          >
            <Icon name="X" className="size-4" />
          </button>
          <h2>{ru ? "Связи ролей" : "Role connections"}</h2>
          <p>
            {ru
              ? "Перетащите нижнюю точку или границу карточки на другую роль. Можно также нажать нижнюю точку, затем вход другой роли. Изменения сохраняются автоматически."
              : "Drag a role's bottom point or card border onto another role. You can also select the bottom point, then another role's input. Changes save automatically."}
          </p>
          <p>
            {ru
              ? "Нажмите на линию, чтобы изменить или удалить связь. Точки и линии доступны с клавиатуры; Escape отменяет выбор. Правила передачи также доступны в настройках команды."
              : "Select a line to edit or delete it. Points and lines support keyboard navigation; Escape cancels selection. Handoff rules are also available in team settings."}
          </p>
          <div className="workspace-dialog-actions">
            <button
              type="button"
              className="workspace-primary"
              onClick={() => setHelpOpen(false)}
            >
              {ru ? "Понятно" : "Got it"}
            </button>
          </div>
        </div>
      </PersistentResponsiveDrawerShell>
    </section>
  );
}
