const EPS = 0.001;
const finitePoint = (point) =>
  point && Number.isFinite(point.x) && Number.isFinite(point.y);
const rounded = (value) => Math.round(value * 1000) / 1000;
const copyPoint = (point) => ({
  x: rounded(point.x),
  y: rounded(point.y),
  ...(point.pinned ? { pinned: true } : {}),
});
const anchorSides = ["top", "right", "bottom", "left"];
const normalizedSide = (side, port) =>
  anchorSides.includes(side) ? side : port === "input" ? "top" : "bottom";
const validRect = (rect) =>
  rect &&
  [rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite) &&
  rect.right > rect.left &&
  rect.bottom > rect.top;
export function anchorPoint(rect, anchor = {}) {
  if (!validRect(rect)) return null;
  const side = anchorSides.includes(anchor.side) ? anchor.side : "bottom",
    offset = Number.isFinite(anchor.offset)
      ? Math.max(0, Math.min(1, anchor.offset))
      : 0.5,
    width = rect.right - rect.left,
    height = rect.bottom - rect.top,
    radius = Number.isFinite(rect.radius)
      ? Math.max(0, Math.min(rect.radius, width / 2, height / 2))
      : 0,
    x = Math.max(
      rect.left + radius,
      Math.min(rect.right - radius, rect.left + width * offset),
    ),
    y = Math.max(
      rect.top + radius,
      Math.min(rect.bottom - radius, rect.top + height * offset),
    );
  return side === "top"
    ? { x, y: rect.top }
    : side === "bottom"
      ? { x, y: rect.bottom }
      : side === "left"
        ? { x: rect.left, y }
        : { x: rect.right, y };
}
export function projectAnchor(point, rect) {
  if (!finitePoint(point) || !validRect(rect)) return null;
  let selected = null;
  for (const side of anchorSides) {
    const horizontal = side === "top" || side === "bottom",
      length = horizontal ? rect.right - rect.left : rect.bottom - rect.top,
      offset = Math.max(
        0,
        Math.min(
          1,
          ((horizontal ? point.x : point.y) -
            (horizontal ? rect.left : rect.top)) /
            length,
        ),
      ),
      location = anchorPoint(rect, { side, offset }),
      distance = Math.hypot(location.x - point.x, location.y - point.y),
      actualOffset =
        ((horizontal ? location.x : location.y) -
          (horizontal ? rect.left : rect.top)) /
        length;
    if (!selected || distance < selected.distance - EPS)
      selected = {
        side,
        offset: actualOffset,
        x: location.x,
        y: location.y,
        distance,
      };
  }
  return selected;
}
export const pointBlocked = (point, rects) =>
  rects.some(
    (rect) =>
      point.x > rect.left + EPS &&
      point.x < rect.right - EPS &&
      point.y > rect.top + EPS &&
      point.y < rect.bottom - EPS,
  );
const segmentClear = (a, b, rects) =>
  !rects.some((rect) =>
    Math.abs(a.x - b.x) < EPS
      ? a.x > rect.left + EPS &&
        a.x < rect.right - EPS &&
        Math.max(a.y, b.y) > rect.top + EPS &&
        Math.min(a.y, b.y) < rect.bottom - EPS
      : a.y > rect.top + EPS &&
        a.y < rect.bottom - EPS &&
        Math.max(a.x, b.x) > rect.left + EPS &&
        Math.min(a.x, b.x) < rect.right - EPS,
  );
function simplify(points) {
  const result = [];
  for (const raw of points) {
    const point = copyPoint(raw),
      last = result.at(-1);
    if (
      last &&
      Math.abs(last.x - point.x) < EPS &&
      Math.abs(last.y - point.y) < EPS
    ) {
      if (point.pinned) last.pinned = true;
      continue;
    }
    while (result.length > 1 && !result.at(-1).pinned) {
      const a = result.at(-2),
        b = result.at(-1);
      if (
        (Math.abs(a.x - b.x) < EPS && Math.abs(b.x - point.x) < EPS) ||
        (Math.abs(a.y - b.y) < EPS && Math.abs(b.y - point.y) < EPS)
      )
        result.pop();
      else break;
    }
    result.push(point);
  }
  return result;
}
export function roundedPath(points, radius = 6) {
  if (!points.length) return "";
  const number = (value) => String(rounded(value));
  let path = "M " + number(points[0].x) + " " + number(points[0].y);
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1],
      b = points[i],
      c = points[i + 1],
      before = Math.hypot(b.x - a.x, b.y - a.y),
      after = Math.hypot(c.x - b.x, c.y - b.y),
      turn =
        Math.abs((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)) > EPS,
      r = turn && !b.pinned ? Math.min(radius, before / 2, after / 2) : 0;
    if (!r) {
      path += " L " + number(b.x) + " " + number(b.y);
      continue;
    }
    const start = {
        x: b.x + ((a.x - b.x) * r) / before,
        y: b.y + ((a.y - b.y) * r) / before,
      },
      end = {
        x: b.x + ((c.x - b.x) * r) / after,
        y: b.y + ((c.y - b.y) * r) / after,
      };
    path +=
      " L " +
      number(start.x) +
      " " +
      number(start.y) +
      " Q " +
      number(b.x) +
      " " +
      number(b.y) +
      " " +
      number(end.x) +
      " " +
      number(end.y);
  }
  if (points.length > 1) {
    const last = points.at(-1);
    path += " L " + number(last.x) + " " + number(last.y);
  }
  return path;
}
class MinHeap {
  constructor() {
    this.items = [];
  }
  push(value) {
    const a = this.items;
    let i = a.length;
    a.push(value);
    while (i) {
      const parent = (i - 1) >> 1;
      if (a[parent].cost <= value.cost) break;
      a[i] = a[parent];
      i = parent;
    }
    a[i] = value;
  }
  pop() {
    const a = this.items;
    if (!a.length) return null;
    const top = a[0],
      last = a.pop();
    if (a.length) {
      let i = 0;
      while (i * 2 + 1 < a.length) {
        let child = i * 2 + 1;
        if (child + 1 < a.length && a[child + 1].cost < a[child].cost) child++;
        if (a[child].cost >= last.cost) break;
        a[i] = a[child];
        i = child;
      }
      a[i] = last;
    }
    return top;
  }
  get length() {
    return this.items.length;
  }
}
function gridPath(start, end, rects, extra = []) {
  const xs = [start.x, end.x, ...extra.map((point) => point.x)],
    ys = [start.y, end.y, ...extra.map((point) => point.y)];
  for (const rect of rects) {
    xs.push(rect.left, rect.right);
    ys.push(rect.top, rect.bottom);
  }
  xs.push(
    4,
    Math.max(
      start.x,
      end.x,
      ...rects.map((rect) => rect.right),
      ...extra.map((point) => point.x),
    ) + 24,
  );
  ys.push(
    4,
    Math.max(
      start.y,
      end.y,
      ...rects.map((rect) => rect.bottom),
      ...extra.map((point) => point.y),
    ) + 24,
  );
  const unique = (values) =>
      [
        ...new Set(
          values
            .filter((value) => Number.isFinite(value) && value >= 4)
            .map(rounded),
        ),
      ].sort((a, b) => a - b),
    columns = unique(xs),
    rows = unique(ys),
    nodes = [],
    index = new Map();
  for (let x = 0; x < columns.length; x++)
    for (let y = 0; y < rows.length; y++) {
      const point = { x: columns[x], y: rows[y] };
      if (pointBlocked(point, rects)) continue;
      const node = { ...point, id: nodes.length, column: x, row: y };
      nodes.push(node);
      index.set(x + ":" + y, node);
    }
  const locate = (point) =>
      index.get(
        columns.indexOf(rounded(point.x)) +
          ":" +
          rows.indexOf(rounded(point.y)),
      ),
    source = locate(start),
    goal = locate(end);
  if (!source || !goal) return null;
  const distance = new Float64Array(nodes.length * 3);
  distance.fill(Infinity);
  const previous = new Int32Array(nodes.length * 3);
  previous.fill(-1);
  const heap = new MinHeap(),
    initial = source.id * 3;
  distance[initial] = 0;
  heap.push({ state: initial, cost: 0 });
  let final = -1;
  while (heap.length) {
    const current = heap.pop();
    if (current.cost !== distance[current.state]) continue;
    const node = nodes[Math.floor(current.state / 3)],
      direction = current.state % 3;
    if (node === goal) {
      final = current.state;
      break;
    }
    for (const [dx, dy, nextDirection] of [
      [-1, 0, 1],
      [1, 0, 1],
      [0, -1, 2],
      [0, 1, 2],
    ]) {
      const next = index.get(node.column + dx + ":" + (node.row + dy));
      if (!next || !segmentClear(node, next, rects)) continue;
      const cost =
          current.cost +
          Math.abs(next.x - node.x) +
          Math.abs(next.y - node.y) +
          (direction && direction !== nextDirection ? 18 : 0),
        state = next.id * 3 + nextDirection;
      if (cost + EPS >= distance[state]) continue;
      distance[state] = cost;
      previous[state] = current.state;
      heap.push({ state, cost });
    }
  }
  if (final < 0) return null;
  const result = [];
  for (let state = final; state >= 0; state = previous[state])
    result.push({
      x: nodes[Math.floor(state / 3)].x,
      y: nodes[Math.floor(state / 3)].y,
    });
  return result.reverse();
}
const cache = new Map();
function terminalStub(point, side, rects) {
  const normal =
      side === "top"
        ? { x: 0, y: -1 }
        : side === "right"
          ? { x: 1, y: 0 }
          : side === "left"
            ? { x: -1, y: 0 }
            : { x: 0, y: 1 },
    own = rects.filter((rect) => pointBlocked(point, [rect])),
    foreign = rects.filter((rect) => !own.includes(rect)),
    distances = [20];
  for (const rect of foreign) {
    if (
      (normal.y &&
        (point.x <= rect.left + EPS || point.x >= rect.right - EPS)) ||
      (normal.x && (point.y <= rect.top + EPS || point.y >= rect.bottom - EPS))
    )
      continue;
    for (const boundary of normal.y
      ? [rect.top, rect.bottom]
      : [rect.left, rect.right]) {
      const distance = normal.y
        ? (boundary - point.y) * normal.y
        : (boundary - point.x) * normal.x;
      if (distance > 0 && distance <= 20)
        distances.push(distance, Math.max(0.001, distance - 0.01));
    }
  }
  for (const distance of [...new Set(distances)].sort((a, b) => b - a)) {
    const candidate = {
      x: Math.max(4, rounded(point.x + normal.x * distance)),
      y: Math.max(4, rounded(point.y + normal.y * distance)),
    };
    if (
      !pointBlocked(candidate, rects) &&
      segmentClear(point, candidate, foreign)
    )
      return candidate;
  }
  return null;
}
export function routeOrthogonal({
  start,
  end,
  fromPort = "output",
  toPort = "input",
  fromSide,
  toSide,
  obstacles = [],
  via = null,
  _padding = 8,
}) {
  if (!finitePoint(start) || !finitePoint(end))
    return {
      valid: false,
      points: [],
      path: "",
      bend: null,
      viaApplied: false,
      bounds: { width: 0, height: 0 },
    };
  fromSide = normalizedSide(fromSide, fromPort);
  toSide = normalizedSide(toSide, toPort);
  const padding = [8, 4, 2].includes(_padding) ? _padding : 8;
  const rects = obstacles
      .filter(
        (rect) =>
          Number.isFinite(rect.left) &&
          Number.isFinite(rect.top) &&
          Number.isFinite(rect.right) &&
          Number.isFinite(rect.bottom),
      )
      .map((rect) => ({
        left: rounded(rect.left - padding),
        top: rounded(rect.top - padding),
        right: rounded(rect.right + padding),
        bottom: rounded(rect.bottom + padding),
      })),
    requested =
      finitePoint(via) && via.x >= 4 && via.y >= 4 && !pointBlocked(via, rects)
        ? { ...copyPoint(via), pinned: true }
        : null,
    key = JSON.stringify([
      copyPoint(start),
      copyPoint(end),
      fromSide,
      toSide,
      rects,
      requested,
    ]);
  if (cache.has(key)) return cache.get(key);
  const source = terminalStub(start, fromSide, rects),
    goal = terminalStub(end, toSide, rects);
  let waypoint = requested,
    first =
      source && goal
        ? gridPath(source, waypoint || goal, rects, waypoint ? [waypoint] : [])
        : null,
    second =
      waypoint && source && goal
        ? gridPath(waypoint, goal, rects, [waypoint])
        : [];
  if (waypoint && (!first || !second)) {
    waypoint = null;
    first = source && goal ? gridPath(source, goal, rects) : null;
    second = [];
  }
  let points = [];
  if (first && second)
    points = simplify([
      start,
      ...first.slice(0, -1),
      ...(waypoint ? [waypoint] : first.slice(-1)),
      ...(waypoint ? second.slice(1) : []),
      end,
    ]);
  const path = roundedPath(points, Math.min(6, padding * 0.75)),
    candidates = points
      .slice(1)
      .map((point, i) => ({
        point: {
          x: (point.x + points[i].x) / 2,
          y: (point.y + points[i].y) / 2,
        },
        length:
          Math.abs(point.x - points[i].x) + Math.abs(point.y - points[i].y),
      }))
      .filter((item) => !pointBlocked(item.point, rects))
      .sort((a, b) => b.length - a.length),
    bend = waypoint || candidates[0]?.point || null,
    result = {
      valid: points.length > 1,
      points,
      path,
      bend,
      viaApplied: !!waypoint,
      bounds: {
        width: Math.max(0, ...points.map((point) => point.x)) + 24,
        height: Math.max(0, ...points.map((point) => point.y)) + 24,
      },
    };
  if (!result.valid && padding > 2) {
    const fallback = routeOrthogonal({
      start,
      end,
      fromSide,
      toSide,
      fromPort,
      toPort,
      obstacles,
      via,
      _padding: padding === 8 ? 4 : 2,
    });
    if (cache.size >= 96) cache.delete(cache.keys().next().value);
    cache.set(key, fallback);
    return fallback;
  }
  if (cache.size >= 96) cache.delete(cache.keys().next().value);
  cache.set(key, result);
  return result;
}
