import type { Binding, BoardElement, Point } from "./model.js";

export function bounds(element: BoardElement) {
  return { x: Math.min(element.x, element.x + element.w), y: Math.min(element.y, element.y + element.h),
    w: Math.abs(element.w), h: Math.abs(element.h) };
}
export function unionBounds(elements: BoardElement[]) {
  const boxes = elements.map(bounds);
  const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}
export function contains(outer: BoardElement, inner: BoardElement) {
  const a = bounds(outer), b = bounds(inner);
  return a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;
}
export function anchorPoint(target: BoardElement, side: Binding["side"]): Point {
  const b = bounds(target);
  return { x: side === "left" ? b.x : side === "right" ? b.x + b.w : b.x + b.w / 2,
    y: side === "top" ? b.y : side === "bottom" ? b.y + b.h : b.y + b.h / 2 };
}
export function nearestBinding(target: BoardElement, point: Point): Binding {
  const sides: Binding["side"][] = ["top", "right", "bottom", "left"];
  sides.sort((a, b) => distance(anchorPoint(target, a), point) - distance(anchorPoint(target, b), point));
  return { elementId: target.id, side: sides[0]! };
}
export function distance(a: Point, b: Point) { return Math.hypot(a.x - b.x, a.y - b.y); }
export function resolveArrow(element: BoardElement, elements: Map<string, BoardElement>): BoardElement {
  if (element.kind !== "arrow") return element;
  const startTarget = element.startBinding && elements.get(element.startBinding.elementId);
  const endTarget = element.endBinding && elements.get(element.endBinding.elementId);
  const start = startTarget && element.startBinding ? anchorPoint(startTarget, element.startBinding.side) : element;
  const end = endTarget && element.endBinding ? anchorPoint(endTarget, element.endBinding.side) : { x: element.x + element.w, y: element.y + element.h };
  return { ...element, x: start.x, y: start.y, w: end.x - start.x, h: end.y - start.y };
}
export function segmentDistance(point: Point, a: Point, b: Point) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = dx === 0 && dy === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy)));
  return distance(point, { x: a.x + t * dx, y: a.y + t * dy });
}
export function strokeHit(element: BoardElement, point: Point, radius: number) {
  if (element.kind !== "stroke" || !element.points?.length) return false;
  const points = element.points.map((p) => ({ x: element.x + p.x * element.w, y: element.y + p.y * element.h }));
  const threshold = radius + (element.strokeWidth ?? 3) / 2;
  if (points.length === 1) return distance(point, points[0]!) <= threshold;
  return points.some((p, index) => index > 0 && segmentDistance(point, points[index - 1]!, p) <= threshold);
}
