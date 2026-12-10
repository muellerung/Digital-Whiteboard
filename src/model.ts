export const MAX_ELEMENTS = 2000;
export const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 1024 * 1024;
export const MAX_POINTS = 4096;
export const COLORS = ["#fff0a6", "#fbd2e0", "#cfebdf", "#cdddff", "#e7dafa", "#ffffff"];
export const KINDS = ["sticky", "text", "rectangle", "ellipse", "arrow", "stroke", "frame", "presentation", "image"] as const;
export type Kind = (typeof KINDS)[number];
export interface Point { x: number; y: number }
export interface Binding { elementId: string; side: "top" | "right" | "bottom" | "left" }
export interface TextStyle { start: number; end: number; fontSize?: number; bold?: boolean; italic?: boolean }

export interface BoardElement {
  id: string;
  kind: Kind;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  color: string;
  version: number;
  locked?: boolean;
  zIndex?: number;
  groupId?: string;
  groupPath?: string[];
  parentId?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  textStyles?: TextStyle[];
  slideNumber?: number;
  points?: Point[];
  strokeWidth?: number;
  imageData?: string;
  startBinding?: Binding;
  endBinding?: Binding;
}
export function isNoteLike(element: BoardElement | undefined): boolean {
  return element !== undefined && ["sticky", "rectangle", "ellipse"].includes(element.kind);
}

export interface BoardComment {
  id: string;
  elementId: string;
  userId: string;
  author: string;
  text: string;
  createdAt: number;
  imported?: boolean;
}
export interface TimerState { endsAt: number | null; remainingMs: number; version: number }
export interface Presence extends Point {
  id: string;
  clientId: string;
  userId: string;
  username: string;
  boardId: string;
  lastSeen: number;
}
export interface ElementUpdate { id: string; version: number; element: BoardElement | null; previous?: BoardElement | null }
export interface ElementChange { id: string; expectedVersion: number; element: BoardElement | null }

export interface Board {
  id: string;
  name: string;
  updatedAt: number;
}

export interface User {
  id: string;
  username: string;
  admin: boolean;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
}

function coordinate(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 100_000) {
    throw new Error("Koordinaten muessen endliche Zahlen zwischen -100000 und 100000 sein.");
  }
  return value;
}
function isKind(value: unknown): value is Kind {
  return typeof value === "string" && KINDS.some((kind) => kind === value);
}
function parseBinding(value: unknown): Binding {
  if (!isRecord(value) || !validId(value.elementId) ||
      !["top", "right", "bottom", "left"].includes(String(value.side))) throw new Error("Ungueltige Pfeil-Andockung.");
  const side = value.side;
  if (side !== "top" && side !== "right" && side !== "bottom" && side !== "left") throw new Error("Ungueltige Andockseite.");
  return { elementId: value.elementId, side };
}
export function parseElement(value: unknown): BoardElement {
  if (!isRecord(value)) throw new Error("Objekt muss ein JSON-Objekt sein.");
  const { id, kind, text, color, version } = value;
  if (!validId(id) || !isKind(kind)) {
    throw new Error("Ungueltige Objekt-ID oder Objektart.");
  }
  const x = coordinate(value.x), y = coordinate(value.y), w = coordinate(value.w), h = coordinate(value.h);
  if ((kind !== "arrow" && (w < (kind === "stroke" ? 1 : 20) || h < (kind === "stroke" ? 1 : 20))) ||
      (kind === "arrow" && Math.hypot(w, h) < 5 && !value.startBinding && !value.endBinding)) {
    throw new Error("Das Objekt ist zu klein.");
  }
  if (typeof text !== "string" || text.length > 2000) throw new Error("Text darf maximal 2000 Zeichen enthalten.");
  if (typeof color !== "string" || !/^#[a-fA-F0-9]{6}$/.test(color)) throw new Error("Ungueltige Farbe.");
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) {
    throw new Error("Ungueltige Objektversion.");
  }
  const result: BoardElement = { id, kind, x, y, w, h, text, color: color.toLowerCase(), version };
  if (value.locked !== undefined) {
    if (typeof value.locked !== "boolean") throw new Error("Objektsperre muss ein Wahrheitswert sein.");
    if (value.locked) result.locked = true;
  }
  if (value.zIndex !== undefined) {
    if (typeof value.zIndex !== "number" || !Number.isSafeInteger(value.zIndex) || Math.abs(value.zIndex) > 1_000_000_000) {
      throw new Error("Ungueltige Ebenenposition.");
    }
    result.zIndex = value.zIndex;
  }
  if (value.groupId !== undefined) {
    if (!validId(value.groupId)) throw new Error("Ungueltige Gruppe.");
    result.groupId = value.groupId;
  }
  if (value.groupPath !== undefined) {
    if (!Array.isArray(value.groupPath) || value.groupPath.length < 1 || value.groupPath.length > 32 ||
        !value.groupPath.every(validId) || new Set(value.groupPath).size !== value.groupPath.length ||
        value.groupPath[0] !== result.groupId) throw new Error("Ungueltige Gruppenverschachtelung (maximal 32 Ebenen).");
    result.groupPath = [...value.groupPath];
  }
  if (kind === "presentation") {
    if (result.groupId || Math.abs(w / h - 16 / 9) > .001) throw new Error("Praesentationsrahmen muessen ungruppiert im Format 16:9 sein.");
    if (value.slideNumber !== undefined) {
      if (typeof value.slideNumber !== "number" || !Number.isSafeInteger(value.slideNumber) || value.slideNumber < 1 || value.slideNumber > MAX_ELEMENTS) {
        throw new Error("Foliennummer muss zwischen 1 und 2000 liegen.");
      }
      result.slideNumber = value.slideNumber;
    }
  }
  if (value.parentId !== undefined) {
    if (kind !== "stroke" || !validId(value.parentId) || value.parentId === id) throw new Error("Ungueltige Notiz-/Formzuordnung.");
    result.parentId = value.parentId;
  }
  const fontSize = (size: unknown) => {
    if (typeof size !== "number" || !Number.isFinite(size) || size < 6 || size > 200) throw new Error("Schriftgroesse muss zwischen 6 und 200 liegen.");
    return size;
  };
  if (value.fontSize !== undefined) result.fontSize = fontSize(value.fontSize);
  for (const field of ["bold", "italic"] as const) {
    if (value[field] !== undefined) {
      if (typeof value[field] !== "boolean") throw new Error("Textformat muss ein Wahrheitswert sein.");
      result[field] = value[field];
    }
  }
  if (value.textStyles !== undefined) {
    if (!Array.isArray(value.textStyles) || value.textStyles.length > 2000) throw new Error("Zu viele Textformatierungen.");
    result.textStyles = value.textStyles.map((style: unknown) => {
      if (!isRecord(style) || !Number.isInteger(style.start) || !Number.isInteger(style.end) ||
          typeof style.start !== "number" || typeof style.end !== "number" ||
          style.start < 0 || style.end <= style.start || style.end > text.length) throw new Error("Ungueltiger Textbereich.");
      const parsed: TextStyle = { start: style.start, end: style.end };
      if (style.fontSize !== undefined) parsed.fontSize = fontSize(style.fontSize);
      for (const field of ["bold", "italic"] as const) {
        if (style[field] !== undefined) {
          if (typeof style[field] !== "boolean") throw new Error("Ungueltiges Textformat.");
          parsed[field] = style[field];
        }
      }
      return parsed;
    });
  }
  if (value.strokeWidth !== undefined) {
    if (typeof value.strokeWidth !== "number" || !Number.isFinite(value.strokeWidth) || value.strokeWidth < 1 || value.strokeWidth > 40) {
      throw new Error("Strichstaerke muss zwischen 1 und 40 liegen.");
    }
    result.strokeWidth = value.strokeWidth;
  }
  if (kind === "stroke") {
    if (!Array.isArray(value.points) || value.points.length < 1 || value.points.length > MAX_POINTS) throw new Error(`Ein Strich braucht 1-${MAX_POINTS} Punkte.`);
    result.points = value.points.map((point: unknown) => {
      if (!isRecord(point) || typeof point.x !== "number" || typeof point.y !== "number" ||
          !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) {
        throw new Error("Strichpunkte muessen innerhalb des Objekts liegen.");
      }
      return { x: point.x, y: point.y };
    });
  }
  if (kind === "image") {
    if (typeof value.imageData !== "string" || value.imageData.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 30 ||
        !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value.imageData)) {
      throw new Error("Bilder muessen eingebettete PNG-Dateien bis 1 MiB sein.");
    }
    result.imageData = value.imageData;
  }
  if (kind === "arrow") {
    if (value.startBinding !== undefined) result.startBinding = parseBinding(value.startBinding);
    if (value.endBinding !== undefined) result.endBinding = parseBinding(value.endBinding);
    if (result.startBinding?.elementId === id || result.endBinding?.elementId === id) throw new Error("Pfeil kann nicht an sich selbst andocken.");
  }
  return result;
}

export function orderedElements(elements: Iterable<BoardElement>): BoardElement[] {
  return [...elements].sort((a, b) => {
    return (a.zIndex ?? 0) - (b.zIndex ?? 0) ||
      (a.kind === "frame" && b.kind === "frame" ? b.w * b.h - a.w * a.h : 0);
  });
}

export function parseComment(value: unknown): BoardComment {
  if (!isRecord(value) || !validId(value.id) || !validId(value.elementId) ||
      typeof value.userId !== "string" || (value.userId !== "" && !validId(value.userId)) ||
      typeof value.author !== "string" || !value.author.trim() || value.author.length > 80 ||
      typeof value.text !== "string" || !value.text.trim() || value.text.length > 2000 ||
      typeof value.createdAt !== "number" || !Number.isSafeInteger(value.createdAt) || value.createdAt < 0) {
    throw new Error("Ungueltiger Kommentar (maximal 2000 Zeichen).");
  }
  return { id: value.id, elementId: value.elementId, userId: value.userId, author: value.author,
    text: value.text.trim(), createdAt: value.createdAt, ...(value.imported === true ? { imported: true } : {}) };
}
export function validateBindings(elements: Map<string, BoardElement>) {
  for (const element of elements.values()) {
    if (element.parentId && !isNoteLike(elements.get(element.parentId))) throw new Error("Zugehoeriger Notizzettel oder zugehoerige Form fehlt.");
    for (const binding of [element.startBinding, element.endBinding]) {
      if (!binding) continue;
      const target = elements.get(binding.elementId);
      if (!target || target.kind === "arrow" || target.kind === "stroke" || target.kind === "presentation") throw new Error("Pfeil-Andockziel fehlt oder ist ungeeignet.");
    }
  }
}
export function parseImport(value: unknown): { name: string; elements: BoardElement[]; comments: BoardComment[] } {
  if (!isRecord(value) || value.format !== "uniboard" || (value.version !== 1 && value.version !== 2) ||
      typeof value.name !== "string" || !value.name.trim() || value.name.trim().length > 100 ||
      !Array.isArray(value.elements) || value.elements.length > MAX_ELEMENTS) {
    throw new Error(`Ungueltiges UniBoard-Dokument (Version 1/2, maximal ${MAX_ELEMENTS} Objekte).`);
  }
  const elements = value.elements.map(parseElement);
  if (new Set(elements.map((element) => element.id)).size !== elements.length) {
    throw new Error("Doppelte Objekt-IDs im Import.");
  }
  const map = new Map(elements.map((element) => [element.id, element]));
  validateBindings(map);
  if (value.comments !== undefined && (!Array.isArray(value.comments) || value.comments.length > 500)) throw new Error("Maximal 500 Kommentare pro Board.");
  const comments = (Array.isArray(value.comments) ? value.comments : []).map(parseComment);
  if (new Set(comments.map((comment) => comment.id)).size !== comments.length ||
      comments.some((comment) => !map.has(comment.elementId))) throw new Error("Kommentar-IDs sind doppelt oder das zugehoerige Objekt fehlt.");
  return { name: value.name.trim(), elements, comments };
}
