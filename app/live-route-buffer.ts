import type { RoutePoint } from "./route-types";

/** Shrinks long tracks while keeping their original start, latest fix, and gap boundaries. */
export function compactLiveRoutePoints(points: RoutePoint[], maxPoints = 4_000): RoutePoint[] {
  if (points.length <= maxPoints) return points;
  const target = Math.max(2, Math.floor(maxPoints / 2));
  const stride = Math.ceil((points.length - 1) / (target - 1));
  const compacted: RoutePoint[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (index === 0 || index === points.length - 1 || index % stride === 0 || point.breakBefore) {
      compacted.push(point);
    }
  }
  return compacted;
}

export function liveRouteDisplayPoints(points: RoutePoint[], maxPoints = 1_200): RoutePoint[] {
  if (points.length <= maxPoints) return points;
  const stride = Math.ceil((points.length - 1) / (maxPoints - 1));
  const result: RoutePoint[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (index === 0 || index === points.length - 1 || index % stride === 0 || point.breakBefore) result.push(point);
  }
  return result;
}
