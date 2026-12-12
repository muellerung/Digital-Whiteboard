import type { BoardElement, Point, TextStyle } from "./model.js";
import { bounds, contains, distance, segmentDistance } from "./geometry.js";

export const LINE_HOLD_MS = 650;
export const LINE_HOLD_RADIUS = 4;

export function recognizeLine(points: Point[], zoom: number): [Point, Point] | null {
  const start = points[0], end = points.at(-1);
  if (!start || !end || points.length < 2) return null;
  const length = distance(start, end);
  if (length * zoom < 24) return null;
  const tolerance = Math.max(2.5 / zoom, Math.min(12 / zoom, length * .045));
  if (points.some((point) => segmentDistance(point, start, end) > tolerance)) return null;
  let pathLength = 0;
  for (let index = 1; index < points.length; index++) pathLength += distance(points[index - 1]!, points[index]!);
  if (pathLength > length * 1.15 + 4 / zoom) return null;
  return [{ ...start }, { ...end }];
}

export function textBounds(element: BoardElement) {
  if (element.kind === "ellipse") {
    const w = Math.max(1, (element.w - 16) / Math.SQRT2), h = Math.max(1, (element.h - 16) / Math.SQRT2);
    return { x: (element.w - w) / 2, y: (element.h - h) / 2, w, h };
  }
  return { x: 16, y: 8, w: Math.max(1, element.w - 32), h: Math.max(1, element.h - 16) };
}
export function shapeContainsPoint(element: BoardElement, point: Point) {
  if (element.kind === "ellipse") {
    return ((point.x - element.x - element.w / 2) / (element.w / 2)) ** 2 +
      ((point.y - element.y - element.h / 2) / (element.h / 2)) ** 2 <= 1;
  }
  const b = bounds(element);
  return point.x >= b.x && point.x <= b.x + b.w && point.y >= b.y && point.y <= b.y + b.h;
}
export function movesWith(container: BoardElement, child: BoardElement, map: Map<string, BoardElement>) {
  if (container.kind === "presentation" || child.kind === "presentation" || child.id === container.id) return false;
  if (child.parentId === container.id) return true;
  if (child.parentId) {
    const parent = map.get(child.parentId);
    if (!parent || !movesWith(container, parent, map)) return false;
  }
  return container.kind === "frame" && (child.zIndex ?? 0) > (container.zIndex ?? 0) &&
    contains(container, child) && map.has(child.id);
}
export function groupPath(element: BoardElement) {
  return element.groupPath ?? (element.groupId ? [element.groupId] : []);
}
export function regroup(element: BoardElement, id: string | null): BoardElement {
  const copy = { ...element }, path = groupPath(element);
  const next = id ? [id, ...path] : path.slice(1);
  delete copy.groupId; delete copy.groupPath;
  if (next.length) { copy.groupId = next[0]!; copy.groupPath = next; }
  return copy;
}
export function pointInPolygon(point: Point, polygon: Point[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!, b = polygon[j]!;
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
export function polygonContains(element: BoardElement, polygon: Point[]) {
  const b = bounds(element);
  const points = element.kind === "stroke" ? element.points?.map((p) => ({ x: element.x + p.x * element.w, y: element.y + p.y * element.h })) :
    [{ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y }, { x: b.x + b.w, y: b.y + b.h }, { x: b.x, y: b.y + b.h }];
  return polygon.length >= 3 && Boolean(points?.length) && points!.every((p) => pointInPolygon(p, polygon));
}
export function normalizeStroke(element: BoardElement, points: Point[]): BoardElement {
  const x = Math.min(...points.map((p) => p.x)), y = Math.min(...points.map((p) => p.y));
  const w = Math.max(1, Math.max(...points.map((p) => p.x)) - x), h = Math.max(1, Math.max(...points.map((p) => p.y)) - y);
  return { ...element, x, y, w, h, points: points.map((p) => ({ x: (p.x - x) / w, y: (p.y - y) / h })) };
}
export function eraseStroke(element: BoardElement, center: Point, radius: number): Point[][] {
  const points = (element.points ?? []).map((p) => ({ x: element.x + p.x * element.w, y: element.y + p.y * element.h }));
  radius += (element.strokeWidth ?? 4) / 2;
  if (points.length === 1) return distance(points[0]!, center) > radius ? [points] : [];
  const pieces: Point[][] = [];
  let current: Point[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!, dx = b.x - a.x, dy = b.y - a.y;
    const aa = dx * dx + dy * dy, bb = 2 * ((a.x - center.x) * dx + (a.y - center.y) * dy);
    const cc = (a.x - center.x) ** 2 + (a.y - center.y) ** 2 - radius ** 2;
    const discriminant = bb * bb - 4 * aa * cc;
    const cuts = [0, 1];
    if (aa && discriminant > 0) for (const t of [(-bb - Math.sqrt(discriminant)) / (2 * aa), (-bb + Math.sqrt(discriminant)) / (2 * aa)]) {
      if (t > 0 && t < 1) cuts.push(t);
    }
    cuts.sort((x, y) => x - y);
    for (let j = 1; j < cuts.length; j++) {
      const start = cuts[j - 1]!, end = cuts[j]!, middle = (start + end) / 2;
      if (distance({ x: a.x + dx * middle, y: a.y + dy * middle }, center) > radius) {
        const p = { x: a.x + dx * start, y: a.y + dy * start };
        if (!current.length) current.push(p);
        current.push({ x: a.x + dx * end, y: a.y + dy * end });
      } else if (current.length) { pieces.push(current); current = []; }
    }
  }
  if (current.length) pieces.push(current);
  return pieces;
}
export function editedText(element: BoardElement, text: string): BoardElement {
  let prefix = 0, suffix = 0;
  while (prefix < Math.min(text.length, element.text.length) && text[prefix] === element.text[prefix]) prefix++;
  while (suffix < Math.min(text.length, element.text.length) - prefix &&
      text[text.length - 1 - suffix] === element.text[element.text.length - 1 - suffix]) suffix++;
  const delta = text.length - element.text.length, oldEnd = element.text.length - suffix;
  const styles: TextStyle[] = [];
  for (const style of element.textStyles ?? []) {
    if (style.start < prefix) styles.push({ ...style, end: Math.min(style.end, prefix) });
    if (style.end > oldEnd) styles.push({ ...style, start: Math.max(style.start, oldEnd) + delta, end: style.end + delta });
    if (prefix < text.length - suffix && style.start < prefix && style.end > prefix) {
      styles.push({ ...style, start: prefix, end: text.length - suffix });
    }
  }
  return { ...element, text, textStyles: styles.filter((s) => s.end > s.start) };
}
