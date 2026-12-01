import type { Point } from "./model.js";

export interface Contact extends Point {
  id: number;
  type: string;
  width: number;
  height: number;
}
export interface View extends Point { zoom: number }

export class BoardInput {
  readonly touches = new Map<number, Point>();
  private readonly ignored = new Set<number>();
  private penId: number | null = null;
  private lastPenAt = -Infinity;
  penUsed = false;
  navigating = false;

  begin(contact: Contact, now: number): boolean {
    if (contact.type === "pen") {
      if (this.penId !== null) return false;
      this.penId = contact.id;
      this.penUsed = true;
      this.lastPenAt = now;
      for (const id of this.touches.keys()) this.ignored.add(id);
      this.touches.clear();
      this.navigating = false;
      return true;
    }
    if (contact.type !== "touch") return this.penId === null && !this.touches.size && !this.ignored.size;
    if (this.penId !== null || now - this.lastPenAt < 400 || this.isPalm(contact)) {
      this.ignored.add(contact.id);
      return false;
    }
    this.touches.set(contact.id, { x: contact.x, y: contact.y });
    if (this.touches.size >= 2) this.navigating = true;
    return true;
  }

  move(contact: Contact, now: number): boolean {
    if (contact.type === "pen") {
      if (this.penId === null) {
        this.penUsed = true;
        this.lastPenAt = now;
        for (const id of this.touches.keys()) this.ignored.add(id);
        this.touches.clear();
        this.navigating = false;
        return false;
      }
      if (this.penId !== contact.id) return false;
      this.lastPenAt = now;
      return true;
    }
    if (contact.type !== "touch") return this.penId === null && !this.touches.size && !this.ignored.size;
    if (this.ignored.has(contact.id) || !this.touches.has(contact.id)) return false;
    if (this.isPalm(contact)) {
      this.touches.delete(contact.id);
      this.ignored.add(contact.id);
      return false;
    }
    this.touches.set(contact.id, { x: contact.x, y: contact.y });
    return true;
  }

  end(id: number, now: number) {
    if (id === this.penId) { this.penId = null; this.lastPenAt = now; }
    this.touches.delete(id);
    this.ignored.delete(id);
    if (!this.touches.size && !this.ignored.size) this.navigating = false;
  }

  clear() {
    this.touches.clear();
    this.ignored.clear();
    this.penId = null;
    this.navigating = false;
  }

  private isPalm(contact: Contact) {
    return Math.max(contact.width, contact.height) >= 40;
  }
}

export function transformView(start: View, first: Point, second: Point, nextFirst: Point, nextSecond: Point): View {
  const span = Math.hypot(second.x - first.x, second.y - first.y);
  const nextSpan = Math.hypot(nextSecond.x - nextFirst.x, nextSecond.y - nextFirst.y);
  const zoom = Math.max(.15, Math.min(3, start.zoom * (span >= 2 ? nextSpan / span : 1)));
  const center = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
  const nextCenter = { x: (nextFirst.x + nextSecond.x) / 2, y: (nextFirst.y + nextSecond.y) / 2 };
  return {
    x: start.x + center.x / start.zoom - nextCenter.x / zoom,
    y: start.y + center.y / start.zoom - nextCenter.y / zoom,
    zoom
  };
}
