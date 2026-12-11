import { expect, it } from "vitest";
import { routeOrthogonal } from "./team-graph-routing.js";

it("routes around intervening roles without crossing their interiors", () => {
  const obstacle = { left: 80, top: 100, right: 270, bottom: 260 };
  const route = routeOrthogonal({
    start: { x: 175, y: 40 },
    end: { x: 175, y: 320 },
    obstacles: [obstacle],
  });
  expect(route.valid).toBe(true);
  for (let index = 1; index < route.points.length; index++) {
    const a = route.points[index - 1]!,
      b = route.points[index]!;
    expect(a.x === b.x || a.y === b.y).toBe(true);
    if (a.x === b.x && a.x > obstacle.left && a.x < obstacle.right)
      expect(
        Math.max(a.y, b.y) <= obstacle.top ||
          Math.min(a.y, b.y) >= obstacle.bottom,
      ).toBe(true);
    if (a.y === b.y && a.y > obstacle.top && a.y < obstacle.bottom)
      expect(
        Math.max(a.x, b.x) <= obstacle.left ||
          Math.min(a.x, b.x) >= obstacle.right,
      ).toBe(true);
  }
});

it("fails closed for invalid endpoints instead of emitting an invalid SVG path", () => {
  const route = routeOrthogonal({
    start: { x: NaN, y: 40 },
    end: { x: 100, y: 200 },
  });
  expect(route).toMatchObject({ valid: false, path: "", points: [] });
});
