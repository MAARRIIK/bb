export interface GraphPoint {
  x: number;
  y: number;
  pinned?: boolean;
}
export interface GraphRectangle {
  left: number;
  top: number;
  right: number;
  bottom: number;
  radius?: number;
}
export type GraphSide = "top" | "right" | "bottom" | "left";
export interface GraphAnchor {
  side?: GraphSide;
  offset?: number;
}
export function anchorPoint(
  rect: GraphRectangle,
  anchor?: GraphAnchor,
): GraphPoint | null;
export function projectAnchor(
  point: GraphPoint,
  rect: GraphRectangle,
): (GraphPoint & { side: GraphSide; offset: number; distance: number }) | null;
export function pointBlocked(
  point: GraphPoint,
  rectangles: GraphRectangle[],
): boolean;
export function roundedPath(points: GraphPoint[], radius?: number): string;
export function routeOrthogonal(input: {
  start: GraphPoint;
  end: GraphPoint;
  fromPort?: string;
  toPort?: string;
  fromSide?: GraphSide;
  toSide?: GraphSide;
  obstacles?: GraphRectangle[];
  via?: GraphPoint | null;
}): {
  valid: boolean;
  points: GraphPoint[];
  path: string;
  bend: GraphPoint | null;
  viaApplied: boolean;
  bounds: { width: number; height: number };
};
