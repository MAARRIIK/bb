import type { Demo } from "./WorkspaceTeamDemo";
import { useLayoutEffect, useRef } from "react";
import type { AgentTeamActivity } from "@bb/domain";
import { usePrefersReducedMotion } from "@bb/shared-ui/hooks/use-media-query";

type Item = AgentTeamActivity["items"][number];
export function currentActivity(item: Item, generation: number) {
  return (
    item.generationCurrent &&
    item.diagnostic !== "stale-generation" &&
    (!item.execution ||
      (item.execution.requestGeneration === generation &&
        item.execution.taskGeneration === item.task.generation))
  );
}
export function acceptedTransfer(item: Item, generation: number) {
  return (
    currentActivity(item, generation) &&
    !!item.decision &&
    ["bound", "accepted"].includes(item.decision.state)
  );
}
export function routedTasks(
  page: AgentTeamActivity | null | undefined,
  revision: number,
  edgeId: string,
  to: string | undefined,
  from?: string,
) {
  if (
    !page?.graph ||
    page.request.definitionRevision !== revision ||
    page.request.generation !== page.graph.requestGeneration ||
    !["running", "paused", "completed", "succeeded", "failed"].includes(
      page.request.status,
    )
  )
    return [];
  const edge = page.graph.edges.find((e) => e.id === edgeId);
  if (
    !edge ||
    !page.graph.nodes.some(
      (n) =>
        n.id === edge.fromNodeId && (from === undefined || n.roleId === from),
    ) ||
    !page.graph.nodes.some((n) => n.id === edge.toNodeId && n.roleId === to)
  )
    return [];
  const seen = new Set<string>();
  return page.items.filter((item) => {
    if (
      !acceptedTransfer(item, page.request.generation) ||
      seen.has(item.task.id)
    )
      return false;
    const matches =
      item.decision?.edgeId === edgeId &&
      item.task.roleId === to &&
      (!item.decision.nodeId || item.decision.nodeId === edge.toNodeId) &&
      (item.diagnostic === "settled" ||
        item.diagnostic === "failed" ||
        ((!item.branch || item.branch.current) &&
          ["running", "paused"].includes(page.request.status) &&
          [
            "native-running",
            "queued",
            "awaiting-verification",
            "waiting-children",
          ].includes(item.diagnostic)));
    if (matches) seen.add(item.task.id);
    return matches;
  });
}
function roleItems(page: AgentTeamActivity, roleId: string) {
  return page.items.filter(
    (item) =>
      item.task.roleId === roleId &&
      currentActivity(item, page.request.generation) &&
      (!item.branch ||
        item.branch.current ||
        item.diagnostic === "settled" ||
        item.diagnostic === "failed" ||
        item.diagnostic === "cancelled"),
  );
}
function activeRoleTask(item: Item, status: string | undefined) {
  return (
    (status === "running" || status === "paused") &&
    ["native-running", "waiting-children", "awaiting-verification"].includes(
      item.diagnostic,
    )
  );
}
export function roleActivityStatus(
  page: AgentTeamActivity | null | undefined,
  roleId: string,
) {
  if (!page) return null;
  const items = roleItems(page, roleId);
  let latest: Item | undefined;
  for (const item of items) {
    if (!latest || (item.activityAt ?? -1) >= (latest.activityAt ?? -1))
      latest = item;
  }
  if (latest?.task.status === "failed") return "failed";
  if (items.some((item) => activeRoleTask(item, page.request.status)))
    return page.request.status;
  if (latest?.diagnostic === "stopping-awaiting-terminal") return "stopping";
  if (latest?.diagnostic === "cancelled") return "cancelled";
  return latest?.task.status ?? "waiting";
}

export function RoleActivity({
  page,
  roleId,
  demo,
}: {
  demo?: Demo | null;
  page: AgentTeamActivity | null | undefined;
  roleId: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const previous = useRef(new Set<string>());
  const reduced = usePrefersReducedMotion();
  const current = page ? roleItems(page, roleId) : [];
  const key = (item: Item) =>
    JSON.stringify([
      page?.request.id,
      page?.request.generation,
      item.task.id,
      item.task.generation,
    ]);
  const states = demo
    ? demo.tasks.flatMap((task, index) =>
        task.role !== roleId
          ? []
          : [
              {
                id: JSON.stringify([
                  "demo",
                  demo.key,
                  demo.round,
                  index,
                  task.attempt,
                ]),
                running:
                  task.status === "running" ||
                  task.status === "awaiting_review",
                done: task.status === "completed" || task.status === "failed",
                failed: task.status === "failed",
              },
            ],
      )
    : current.map((item) => ({
        id: key(item),
        running: activeRoleTask(item, page?.request.status),
        done: item.diagnostic === "settled" || item.diagnostic === "failed",
        failed: item.diagnostic === "failed",
      }));
  const running = states.filter((task) => task.running);
  const paused = (demo?.mode ?? page?.request.status) === "paused";
  useLayoutEffect(() => {
    const node = ref.current;
    const completed = states.find(
      (task) => previous.current.has(task.id) && task.done,
    );
    const entering =
      running.length && !running.some((task) => previous.current.has(task.id));
    const stopped = previous.current.size && !running.length;
    previous.current = new Set(running.map((task) => task.id));
    if (!node) return;
    const skip = reduced || paused || (!demo && !page);
    if (skip || entering || stopped)
      node.getAnimations?.().forEach((animation) => animation.cancel());
    if (skip) return;
    if (entering) {
      node.animate?.(
        [
          {
            borderColor: "#6e747c",
            boxShadow: "0 0 0 1px #86c5a305, 0 0 2px #86c5a303",
          },
          {
            borderColor: "#86c5a3",
            boxShadow: "0 0 0 1px #86c5a329, 0 0 14px #86c5a31a",
          },
        ],
        { duration: 200, easing: "cubic-bezier(.2,0,.2,1)" },
      );
    } else if (completed && !running.length) {
      node.dataset.failed = String(completed.failed);
      node.animate?.([{ opacity: 1 }, { opacity: 0 }], {
        duration: 300,
        easing: "cubic-bezier(.2,0,.2,1)",
      });
    }
  });
  return (
    <span
      aria-hidden="true"
      ref={ref}
      className="workspace-role-activity"
      data-running={running.length > 0}
    />
  );
}

export function WorkspaceTeamMotion({
  item,
  path,
  routeLength,
  scale,
  paused,
}: {
  item: Pick<Item, "diagnostic">;
  path: string;
  routeLength: number;
  scale: number;
  paused: boolean;
}) {
  const line = useRef<SVGPathElement>(null);
  const reduced = usePrefersReducedMotion();
  const clock = useRef({ age: 0, duration: 0, exit: -1, finished: false });
  const queued = item.diagnostic === "queued";
  const failed = item.diagnostic === "failed";
  const done = item.diagnostic === "settled" || failed;
  useLayoutEffect(() => {
    const node = line.current;
    if (!node || !node.getTotalLength) return;
    const time = clock.current;
    const dots = node.parentElement!.querySelectorAll("circle");
    if (reduced || paused || done) {
      node.getAnimations?.().forEach((animation) => animation.cancel());
      dots.forEach((dot) =>
        dot.getAnimations?.().forEach((animation) => animation.cancel()),
      );
    }
    if (done && (time.age === 0 || reduced || time.finished)) {
      time.finished = true;
      node.style.visibility = "hidden";
      dots.forEach((dot) => (dot.style.visibility = "hidden"));
      return;
    }
    const length = node.getTotalLength();
    if (!time.duration)
      time.duration = Math.max(
        1200,
        Math.min(2800, Math.round(((routeLength * scale) / 160) * 1000)),
      );
    if (!paused && !reduced && !done && !queued && time.age === 0) {
      const fade = [{ opacity: 0.12 }, { opacity: 1 }];
      const timing = { duration: 200, easing: "cubic-bezier(.2,0,.2,1)" };
      node.animate?.(fade, timing);
      dots.forEach((dot, index) => {
        dot.animate?.(fade, { ...timing, delay: (index * time.duration) / 4 });
      });
    }
    if (done && time.exit < 0) time.exit = time.age;
    let frame = 0,
      last = performance.now();
    function paint(now: number) {
      if (!node) return;
      if (!paused) time.age += Math.max(0, now - last);
      last = now;
      const progress = time.age / time.duration;
      const tail = done ? Math.min(1, progress - time.exit / time.duration) : 0;
      const head = reduced ? 1 : Math.min(1, progress);
      if (tail >= 1) time.finished = true;
      node.style.visibility = tail >= 1 ? "hidden" : "visible";
      node.style.strokeDasharray = Math.max(0, head - tail) + " 1";
      node.style.strokeDashoffset = String(-tail);
      dots.forEach((dot, i) => {
        const start = (done ? time.exit / time.duration : progress) - i / 4;
        const t = (start % 1) + tail;
        const show = !failed && !paused && !reduced && start >= 0 && t < 1;
        dot.style.visibility = show ? "visible" : "hidden";
        if (show) {
          const point = node.getPointAtLength(length * t);
          dot.setAttribute("cx", String(point.x));
          dot.setAttribute("cy", String(point.y));
          dot.style.opacity = String(
            done ? Math.min(1, ((1 - t) * time.duration) / 200) : 1,
          );
        }
      });
      if (!paused && !reduced && tail < 1) frame = requestAnimationFrame(paint);
    }
    paint(last);
    return () => cancelAnimationFrame(frame);
  }, [path, routeLength, scale, paused, reduced, done, failed, queued]);
  return (
    <g aria-hidden="true" pointerEvents="none">
      <path
        ref={line}
        pathLength={1}
        stroke={failed ? "#df8b98" : "#86c5a3"}
        strokeLinecap="round"
        strokeWidth={queued ? 1 : 1.6}
        strokeOpacity={0.95}
        fill="none"
        d={path}
      />
      {[0, 1, 2, 3].map((i) => (
        <circle
          key={i}
          visibility="hidden"
          fill="white"
          r={2.7 / scale}
          style={{ filter: "drop-shadow(0 0 2px #ffffff90)" }}
        />
      ))}
    </g>
  );
}
