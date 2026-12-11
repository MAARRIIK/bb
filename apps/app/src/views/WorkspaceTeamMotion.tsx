import { useLayoutEffect, useRef } from "react";
import type { AgentTeamActivity } from "@bb/domain";
import { usePrefersReducedMotion } from "@bb/shared-ui/hooks/use-media-query";

type Item = AgentTeamActivity["items"][number];
export function routedTasks(
  page: AgentTeamActivity | null | undefined,
  revision: number,
  edgeId: string,
  to: string | undefined,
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
    !page.graph.nodes.some((n) => n.id === edge.toNodeId && n.roleId === to)
  )
    return [];
  const seen = new Set<string>();
  return page.items.filter((item) => {
    if (!item.generationCurrent || seen.has(item.task.id)) return false;
    seen.add(item.task.id);
    return (
      item.decision?.edgeId === edgeId &&
      ["bound", "accepted"].includes(item.decision.state) &&
      item.task.roleId === to &&
      (!item.decision.nodeId || item.decision.nodeId === edge.toNodeId) &&
      (!item.execution ||
        (item.execution.requestGeneration === page.request.generation &&
          item.execution.taskGeneration === item.task.generation)) &&
      (item.diagnostic === "settled" ||
        item.diagnostic === "failed" ||
        ((!item.branch || item.branch.current) &&
          ["running", "paused"].includes(page.request.status) &&
          [
            "native-running",
            "queued",
            "awaiting-verification",
            "waiting-children",
          ].includes(item.diagnostic)))
    );
  });
}
export function RoleActivity({
  page,
  roleId,
}: {
  page: AgentTeamActivity | null | undefined;
  roleId: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const previous = useRef(new Set<string>());
  const reduced = usePrefersReducedMotion();
  const current =
    page?.items.filter(
      (item) =>
        item.generationCurrent &&
        item.task.roleId === roleId &&
        (!item.branch || item.branch.current),
    ) ?? [];
  const key = (item: Item) =>
    JSON.stringify([
      page?.request.id,
      page?.request.generation,
      item.task.id,
      item.task.generation,
    ]);
  const running = current.filter((item) =>
    ["native-running", "waiting-children", "awaiting-verification"].includes(
      item.diagnostic,
    ),
  );
  useLayoutEffect(() => {
    const node = ref.current;
    const completed = current.find(
      (item) =>
        previous.current.has(key(item)) &&
        (item.diagnostic === "settled" || item.diagnostic === "failed"),
    );
    previous.current = new Set(running.map(key));
    if (!node) return;
    if (running.length || reduced || !page)
      node.getAnimations?.().forEach((animation) => animation.cancel());
    else if (completed && page.request.status !== "paused") {
      node.dataset.failed = String(completed.diagnostic === "failed");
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
  item: Item;
  path: string;
  routeLength: number;
  scale: number;
  paused: boolean;
}) {
  const line = useRef<SVGPathElement>(null);
  const reduced = usePrefersReducedMotion();
  const clock = useRef({ age: 0, duration: 0, exit: -1 });
  const failed = item.diagnostic === "failed";
  const done = item.diagnostic === "settled" || failed;
  useLayoutEffect(() => {
    const node = line.current;
    if (!node || !node.getTotalLength) return;
    const time = clock.current;
    if (done && (time.age === 0 || reduced)) {
      node.style.visibility = "hidden";
      node
        .parentElement!.querySelectorAll("circle")
        .forEach((dot) => (dot.style.visibility = "hidden"));
      return;
    }
    const length = node.getTotalLength();
    if (!time.duration)
      time.duration = Math.max(
        1200,
        Math.min(2800, Math.round(((routeLength * scale) / 160) * 1000)),
      );
    const dots = node.parentElement!.querySelectorAll("circle");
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
  }, [path, routeLength, scale, paused, reduced, done, failed]);
  return (
    <g aria-hidden="true" pointerEvents="none">
      <path
        ref={line}
        pathLength={1}
        stroke={failed ? "#df8b98" : "#86c5a3"}
        strokeLinecap="round"
        strokeWidth={1.6}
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
