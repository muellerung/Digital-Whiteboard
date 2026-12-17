import { COLORS, MAX_ELEMENTS, MAX_IMAGE_BYTES, MAX_IMPORT_BYTES, MAX_POINTS, isNoteLike, isRecord, orderedElements, parseElement, parseImport } from "./model.js";
import type { Board, BoardComment, BoardElement, ElementChange, ElementUpdate, Kind, Point, Presence, TimerState, User } from "./model.js";
import { bounds, contains, distance, resolveArrow, strokeHit, unionBounds } from "./geometry.js";
import { LINE_HOLD_MS, LINE_HOLD_RADIUS, editedText, eraseStroke, groupPath, movesWith, normalizeStroke, polygonContains, recognizeLine, regroup, shapeContainsPoint, textBounds } from "./whiteboard.js";
import { BoardInput, transformView } from "./input.js";
import type { Contact, View } from "./input.js";

function el<T extends Element = HTMLElement>(id: string): T {
  const found = document.querySelector<T>(`#${id}`);
  if (!found) throw new Error(`Oberflächenelement fehlt: ${id}`);
  return found;
}
function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}
function makeId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((n) => n.toString(16).padStart(2, "0")).join("");
}
const canvas = el<SVGSVGElement>("canvas"), layer = el<SVGGElement>("elements");
const selectionLayer = el<SVGGElement>("selection"), presenceLayer = el<SVGGElement>("presence-layer");
const background = el<SVGRectElement>("background"), textInput = el<HTMLTextAreaElement>("element-text");
const kinds: Record<Kind, string> = { sticky: "Haftnotiz", text: "Text", rectangle: "Rechteck", ellipse: "Ellipse",
  arrow: "Pfeil", stroke: "Freihandstrich", frame: "Rahmen", presentation: "Präsentationsrahmen", image: "Bild" };
type Tool = Exclude<Kind, "image"> | "select" | "lasso" | "eraser" | "point-eraser";
type Change =
  | { type: "boards" }
  | { type: "batch"; boardId: string; updates: ElementUpdate[] }
  | { type: "upsert"; boardId: string; element: BoardElement }
  | { type: "delete"; boardId: string; id: string; version: number }
  | { type: "comment"; boardId: string; comment: BoardComment }
  | { type: "comment-delete"; boardId: string; id: string }
  | { type: "timer"; boardId: string; timer: TimerState; serverNow: number }
  | { type: "presence"; boardId: string; presence?: Presence | null; id?: string }
  | { type: "refresh"; boardId: string };
interface Snapshot {
  board: Board; elements: BoardElement[]; deleted: { id: string; version: number }[];
  comments: BoardComment[]; timer: TimerState; presences: Presence[]; serverNow: number;
}
interface HistoryEntry { before: Map<string, BoardElement | null>; after: Map<string, BoardElement | null>; bytes: number }
interface Gesture {
  mode: "pan" | "move" | "draw" | "resize" | "marquee" | "lasso" | "erase" | "create";
  pointerId: number; start: Point; screen: Point; view: Point; boardId: string;
  originals: Map<string, BoardElement>; previews: Map<string, BoardElement>;
  points: Point[]; erased: Map<string, BoardElement>; baseSelection: Set<string>; end: Point;
  targetId: string | null;
  lineHold?: { anchor: Point; timer: ReturnType<typeof setTimeout> };
  straightLine?: [Point, Point];
}
class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
let user: User | null = null, setup = false, demoAccountsEnabled = false, currentBoard: Board | null = null;
let boards: Board[] = [], elements = new Map<string, BoardElement>(), revisions = new Map<string, number>();
let comments = new Map<string, BoardComment>(), presences = new Map<string, Presence>();
let selected = new Set<string>(), tool: Tool = "select", fillColor = COLORS[0]!;
let stream: EventSource | null = null, gesture: Gesture | null = null;
let busy = 0, space = false, loadSequence = 0, authGeneration = 0;
let loadQueue: Change[] | null = null, inspectorId: string | null = null, inspectorVersion = 0, inspectorDirty = false;
let undoStack: HistoryEntry[] = [], redoStack: HistoryEntry[] = [], clipboard: BoardElement[] = [], pasteOffset = 0;
let toastTimer: ReturnType<typeof setTimeout>, renderPending = false;
let frameListSignature = "";
let searchSignature = "", inspectorHidden = true;
let inlineEdit: { original: BoardElement; boardId: string; saving: boolean } | null = null;
const inlineEditor = el<HTMLTextAreaElement>("inline-editor");
let toolbarPosition: Point | null = null;
let toolbarDrag: { pointerId: number; x: number; y: number; start: Point } | null = null;
let lastObjectTap: { id: string; time: number; point: Point } | null = null;
let timer: TimerState = { endsAt: null, remainingMs: 300_000, version: 0 }, serverOffset = 0, durationDirty = false;
let lastPresencePoint: Point | null = null, lastPresenceSent = 0, presencePending = false, presenceErrorShown = false;
const clientId = makeId(), view = { x: -420, y: -280, zoom: 1 };
const input = new BoardInput();
const pendingInk = new Map<string, BoardElement>();
let inkFlushing = false, inkFailure: Error | null = null, inkFramePending = false;
let navigation: { ids: number[]; points: Point[]; view: View } | null = null;
let presentation: { view: View; selection: Set<string>; frameId: string | null } | null = null;
const historyLimit = 16 * 1024 * 1024;
const inkColor = () => el<HTMLInputElement>("ink-color").value;
const inkWidth = () => Number(el<HTMLSelectElement>("ink-width").value);
let nextLayer = 0, hoveredId: string | null = null;
const eraserRadius = () => Number(el<HTMLSelectElement>("eraser-size").value) / 2;
const objectToolbar = el("object-toolbar");
const objectColors = [...COLORS, "#263a34", "#e05252", "#3d73d9"];
const snap = (value: number) => el<HTMLInputElement>("snap-grid").checked ? Math.round(value / 24) * 24 : value;

function notify(message: string, success = false) {
  const toast = el("toast");
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.toggle("success", success);
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, success ? 4500 : 10000);
}
function report(error: unknown) {
  console.error(error);
  notify(error instanceof Error ? error.message : "Ein unbekannter Fehler ist aufgetreten.");
}
function run(action: () => Promise<void>) { void action().catch(report); }
async function api<T>(path: string, method = "GET", data?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  const options: RequestInit = { method, headers, credentials: "same-origin" };
  if (data !== undefined) { headers["Content-Type"] = "application/json"; options.body = JSON.stringify(data); }
  let response: Response;
  try { response = await fetch(`/api${path}`, options); }
  catch { throw new Error("Server nicht erreichbar. Die Speicherung wurde nicht bestätigt. Bitte Verbindung prüfen."); }
  const result: unknown = await response.json();
  if (!response.ok) {
    if (response.status === 401 && user && !pendingInk.size) signedOut();
    throw new ApiError(response.status, isRecord(result) && typeof result.error === "string" ? result.error : `Serverfehler ${response.status}`);
  }
  return result as T;
}
function resetBoardState() {
  leavePresentation();
  clearPointers();
  lastObjectTap = null;
  inlineEdit = null; inlineEditor.hidden = true;
  gesture = null; elements.clear(); revisions.clear(); comments.clear(); presences.clear(); selected.clear();
  nextLayer = 0; showHoverComments(null); el("note-comments").hidden = true;
  undoStack = []; redoStack = []; inspectorId = null; inspectorDirty = false; lastPresencePoint = null;
  loadQueue = null; loadSequence++; durationDirty = false;
  timer = { endsAt: null, remainingMs: 300_000, version: 0 };
  el<HTMLTextAreaElement>("comment-text").value = "";
}
function signedOut() {
  authGeneration++; stream?.close(); stream = null; user = null; currentBoard = null;
  resetBoardState(); clipboard = [];
  el("auth").hidden = false; el("workspace").hidden = true;
  for (const popover of document.querySelectorAll<HTMLElement>("[popover]:popover-open")) popover.hidePopover();
  for (const dialog of document.querySelectorAll("dialog")) dialog.close();
  el<HTMLInputElement>("password").value = "";
  el("auth-error").textContent = "";
}
function connection(online: boolean) {
  el("connection").classList.toggle("offline", !online);
  el("connection-label").textContent = online ? "Live verbunden" : "Verbindung unterbrochen";
  el("connection").setAttribute("aria-label", el("connection-label").textContent);
  el("connection").title = el("connection-label").textContent;
}
async function sessionStart(account: User) {
  authGeneration++; user = account;
  el("auth").hidden = true; el("workspace").hidden = false;
  el("avatar").textContent = account.username.slice(0, 2).toUpperCase();
  el("avatar").title = account.username; el("add-user").hidden = !account.admin;
  await loadBoards();
  stream?.close(); stream = new EventSource("/api/events");
  stream.addEventListener("sync", () => {
    connection(true); presenceErrorShown = false;
    run(async () => { await loadBoards(false); if (currentBoard) await refreshBoard(); });
  });
  stream.addEventListener("change", (event: MessageEvent<string>) => {
    try {
      const change = JSON.parse(event.data) as Change;
      if (change.type === "boards") { run(() => loadBoards(false)); return; }
      if (change.boardId !== currentBoard?.id) return;
      if (change.type === "refresh") { run(refreshBoard); return; }
      acceptChange(change);
      if (change.type === "presence") { renderPresence(); return; }
      if (change.type === "timer") { updateTimer(); return; }
      if (change.type === "comment" || change.type === "comment-delete") { renderComments(); showHoverComments(hoveredId); return; }
      scheduleRender(); updateInspector();
    } catch (error) { report(error); }
  });
  stream.onerror = () => { connection(false); run(async () => { await api("/me"); }); };
}
function applyUpdates(updates: ElementUpdate[]) {
  for (const update of updates) {
    if (update.version <= (revisions.get(update.id) ?? 0)) continue;
    revisions.set(update.id, update.version);
    if (update.element) { elements.set(update.id, update.element); nextLayer = Math.max(nextLayer, update.element.zIndex ?? 0); }
    else { elements.delete(update.id); selected.delete(update.id); }
  }
}
function applyChange(change: Change) {
  switch (change.type) {
    case "batch": applyUpdates(change.updates); break;
    case "upsert": applyUpdates([{ id: change.element.id, version: change.element.version, element: change.element }]); break;
    case "delete": applyUpdates([{ id: change.id, version: change.version, element: null }]); break;
    case "comment": comments.set(change.comment.id, change.comment); break;
    case "comment-delete": comments.delete(change.id); break;
    case "timer":
      if (change.timer.version >= timer.version) { timer = change.timer; serverOffset = change.serverNow - Date.now(); }
      break;
    case "presence":
      if (change.presence) {
        const old = presences.get(change.presence.id);
        if (!old || old.lastSeen <= change.presence.lastSeen) presences.set(change.presence.id, change.presence);
      } else if (change.id) presences.delete(change.id);
      break;
  }
}
function acceptChange(change: Change) { loadQueue?.push(change); applyChange(change); }
async function loadBoards(openFirst = true) {
  const generation = authGeneration;
  const result = await api<{ boards: Board[] }>("/boards");
  if (generation !== authGeneration || !user) return;
  boards = result.boards; renderBoards();
  if (openFirst && !currentBoard && boards[0]) await openBoard(boards[0]);
  updateWorkspace();
}
function renderBoards() {
  const list = el("board-list"); list.replaceChildren();
  for (const board of boards) {
    const button = document.createElement("button");
    button.className = `board-item${currentBoard?.id === board.id ? " selected" : ""}`; button.title = board.name;
    const icon = document.createElement("span"); icon.className = "board-icon"; icon.textContent = "▧";
    const name = document.createElement("span"); name.textContent = board.name;
    button.append(icon, name); button.addEventListener("click", () => run(() => openBoard(board))); list.append(button);
  }
}
function discardDraft() {
  if (inlineEdit) {
    notify("Bitte den direkt bearbeiteten Text zuerst mit Strg+Enter speichern oder mit Esc verwerfen.");
    return false;
  }
  return (!inspectorDirty && !el<HTMLTextAreaElement>("comment-text").value.trim()) ||
    confirm("Es gibt einen nicht gespeicherten Text- oder Kommentarentwurf. Entwurf verwerfen?");
}
async function openBoard(board: Board) {
  if (inlineEdit) await finishInlineEdit();
  if (busy || gesture || pendingInk.size) throw new Error("Bitte zuerst die laufende Änderung und alle Striche speichern.");
  if (!discardDraft()) return;
  if (currentBoard) {
    await api(`/boards/${currentBoard.id}/presence`, "POST", { clientId, leave: true });
  }
  resetBoardState(); currentBoard = board; setTool("select");
  view.x = -420; view.y = -280; view.zoom = 1;
  renderBoards(); updateWorkspace(); await refreshBoard(); fitView();
}
async function refreshBoard() {
  if (!currentBoard || !user) return;
  const boardId = currentBoard.id, sequence = ++loadSequence, generation = authGeneration;
  const queue: Change[] = []; loadQueue = queue;
  try {
    const result = await api<Snapshot>(`/boards/${boardId}`);
    if (sequence !== loadSequence || generation !== authGeneration || currentBoard?.id !== boardId) return;
    elements = new Map(result.elements.map((element) => [element.id, element]));
    nextLayer = Math.max(nextLayer, ...result.elements.map((element) => element.zIndex ?? 0),
      ...[...pendingInk.values()].map((element) => element.zIndex ?? 0));
    revisions = new Map([...result.elements.map((element): [string, number] => [element.id, element.version]),
      ...result.deleted.map((entry): [string, number] => [entry.id, entry.version])]);
    comments = new Map(result.comments.map((comment) => [comment.id, comment]));
    presences = new Map(result.presences.map((presence) => [presence.id, presence]));
    timer = result.timer; serverOffset = result.serverNow - Date.now();
    for (const change of queue) applyChange(change);
    selected = new Set([...selected].filter((id) => elements.has(id)));
    render(); updateInspector();
  } finally { if (loadQueue === queue) loadQueue = null; }
}
function updateWorkspace() {
  const active = currentBoard !== null;
  el("empty-state").hidden = active;
  for (const id of ["toolbar", "canvas-hint", "view-controls"]) el(id).hidden = !active;
  canvas.toggleAttribute("hidden", !active);
  for (const id of ["export-button", "png-export", "image-button"]) el<HTMLButtonElement>(id).disabled = !active;
  el<HTMLButtonElement>("present-button").disabled = !active;
  el("board-title").textContent = currentBoard?.name ?? "Eure Boards"; el("saving").hidden = !active;
  setTool(tool); updateInspector(); render();
}
function screenPoint(event: { clientX: number; clientY: number }): Point {
  const rect = canvas.getBoundingClientRect();
  return { x: view.x + (event.clientX - rect.left) / view.zoom, y: view.y + (event.clientY - rect.top) / view.zoom };
}
function size() { const rect = canvas.getBoundingClientRect(); return { w: Math.max(rect.width, 1), h: Math.max(rect.height, 1) }; }
function updateView() {
  const { w, h } = size();
  canvas.setAttribute("viewBox", `${view.x} ${view.y} ${w / view.zoom} ${h / view.zoom}`);
  for (const [key, value] of Object.entries({ x: view.x, y: view.y, width: w / view.zoom, height: h / view.zoom })) background.setAttribute(key, String(value));
  el("zoom-level").textContent = `${Math.round(view.zoom * 100)} %`;
  positionInlineEditor(); positionToolbar(); positionObjectToolbar();
}
function zoom(factor: number, point?: Point) {
  if (gesture || input.navigating) return;
  const { w, h } = size(), anchor = point ?? { x: view.x + w / view.zoom / 2, y: view.y + h / view.zoom / 2 }, before = view.zoom;
  view.zoom = Math.max(.15, Math.min(3, before * factor));
  view.x = anchor.x - (anchor.x - view.x) * before / view.zoom; view.y = anchor.y - (anchor.y - view.y) * before / view.zoom;
  render();
}
function fitElements(targets: BoardElement[]) {
  if (!targets.length) { updateView(); return; }
  const b = unionBounds(targets.map((target) => resolveArrow(target, elements))), { w, h } = size();
  view.zoom = Math.max(.15, Math.min(presentation ? 3 : 1.2,
    Math.max(50, w - (presentation ? 48 : 140)) / Math.max(b.w, 1),
    Math.max(50, h - (presentation ? 140 : 220)) / Math.max(b.h, 1)));
  view.x = b.x + b.w / 2 - w / view.zoom / 2; view.y = b.y + b.h / 2 - h / view.zoom / 2; render();
}
function fitView() { if (!gesture) fitElements([...elements.values()]); }
function presentationFrames() {
  return [...elements.values()].filter((element) => element.kind === "presentation")
    .sort((a, b) => (a.slideNumber ?? 1) - (b.slideNumber ?? 1) || a.id.localeCompare(b.id));
}
function showPresentationFrame() {
  if (!presentation) return;
  const frame = presentation.frameId ? elements.get(presentation.frameId) : undefined;
  fitElements(frame ? [frame] : [...elements.values()]);
}
function updatePresentation() {
  if (!presentation) return;
  const frames = presentationFrames();
  let index = frames.findIndex((frame) => frame.id === presentation!.frameId);
  if (index < 0 && (frames.length || presentation.frameId)) {
    presentation.frameId = frames[0]?.id ?? null;
    index = frames.length ? 0 : -1;
    requestAnimationFrame(showPresentationFrame);
  }
  el("presentation-title").textContent = frames[index]?.text || currentBoard?.name || "Board";
  el("presentation-page").textContent = frames.length ? `${index + 1} / ${frames.length}` : "Gesamtes Board";
  el<HTMLButtonElement>("presentation-prev").disabled = index <= 0;
  el<HTMLButtonElement>("presentation-next").disabled = index < 0 || index >= frames.length - 1;
}
function stepPresentation(delta: number) {
  if (!presentation || input.touches.size || gesture) return;
  const frames = presentationFrames(), index = frames.findIndex((frame) => frame.id === presentation!.frameId);
  const next = frames[index + delta];
  if (!next) return;
  presentation.frameId = next.id; showPresentationFrame();
}
function leavePresentation() {
  const previous = presentation;
  if (!previous) return;
  presentation = null;
  clearPointers();
  el("workspace").classList.remove("presenting");
  el("presentation-controls").hidden = true;
  Object.assign(view, previous.view);
  selected = new Set([...previous.selection].filter((id) => elements.has(id)));
  render(); updateInspector();
  if (document.fullscreenElement === el("workspace")) run(() => document.exitFullscreen());
  canvas.focus({ preventScroll: true });
}
el("present-button").addEventListener("click", () => run(async () => {
  if (!currentBoard || presentation) return;
  if (busy || gesture || pendingInk.size || input.touches.size) throw new Error("Bitte zuerst die laufende Änderung und alle Striche speichern.");
  if (inlineEdit) await finishInlineEdit();
  if (inspectorDirty || el<HTMLTextAreaElement>("comment-text").value.trim()) {
    throw new Error("Bitte Text- und Kommentarentwürfe vor der Präsentation speichern oder verwerfen.");
  }
  presentation = { view: { ...view }, selection: new Set(selected), frameId: presentationFrames()[0]?.id ?? null };
  selected.clear();
  el("workspace").classList.add("presenting");
  el("presentation-controls").hidden = false;
  el<HTMLButtonElement>("presentation-fullscreen").disabled = !document.fullscreenEnabled;
  showPresentationFrame(); updateInspector(); canvas.focus({ preventScroll: true });
}));
el("presentation-prev").addEventListener("click", () => stepPresentation(-1));
el("presentation-next").addEventListener("click", () => stepPresentation(1));
el("presentation-exit").addEventListener("click", leavePresentation);
el("presentation-fullscreen").addEventListener("click", () => run(async () => {
  if (document.fullscreenElement === el("workspace")) await document.exitFullscreen();
  else await el("workspace").requestFullscreen();
}));
document.addEventListener("fullscreenchange", () => {
  el("presentation-fullscreen").textContent = document.fullscreenElement === el("workspace") ? "Fenster" : "Vollbild";
});
function ordered(map: Map<string, BoardElement>) {
  return orderedElements(map.values());
}
function drawElement(original: BoardElement, map: Map<string, BoardElement>): SVGGElement {
  const element = resolveArrow(original, map);
  const { id, kind, x, y, w, h, color, text } = element;
  const group = svgEl("g", { "data-id": id, class: `board-object${element.locked ? " locked" : ""}`, transform: `translate(${x} ${y})` });
  if (kind === "stroke") {
    const points = element.points ?? [];
    if (points.length === 1) group.append(svgEl("circle", { cx: points[0]!.x * w, cy: points[0]!.y * h, r: (element.strokeWidth ?? 4) / 2, fill: color }));
    else {
      const path = points.map((point, index) => `${index ? "L" : "M"}${point.x * w},${point.y * h}`).join(" ");
      group.append(svgEl("path", { d: path, fill: "none", stroke: "transparent", "stroke-width": Math.max(element.strokeWidth ?? 4, 12 / view.zoom), "stroke-linecap": "round", "stroke-linejoin": "round" }));
      group.append(svgEl("path", { d: path, fill: "none", stroke: color, "stroke-width": element.strokeWidth ?? 4, "stroke-linecap": "round", "stroke-linejoin": "round" }));
    }
    return group;
  }
  if (kind === "image") {
    group.append(svgEl("image", { href: element.imageData ?? "", width: w, height: h, preserveAspectRatio: "none" })); return group;
  }
  if (kind === "arrow") {
    group.append(svgEl("line", { x1: 0, y1: 0, x2: w, y2: h, stroke: "transparent", "stroke-width": Math.max(element.strokeWidth ?? 2.5, 18 / view.zoom) }));
    group.append(svgEl("line", { x1: 0, y1: 0, x2: w, y2: h, stroke: color === "#fff0a6" ? "#34473f" : color, "stroke-width": element.strokeWidth ?? 2.5,
      "marker-end": "url(#arrow-tip)" })); return group;
  }
  if (kind === "frame" || kind === "presentation") {
    group.append(svgEl("rect", { width: w, height: h, rx: 5, fill: color, "fill-opacity": kind === "presentation" ? 0 : .13,
      stroke: kind === "presentation" ? "#3d73d9" : "#7c9081", "stroke-width": 1.5, "stroke-dasharray": "9 5",
      "pointer-events": kind === "presentation" ? "stroke" : "all" }));
    const title = svgEl("text", { x: 2, y: -12, fill: "#526c58", "font-size": element.fontSize ?? 17,
      "font-weight": element.bold ? 700 : 400, "font-style": element.italic ? "italic" : "normal", "font-family": "Arial, sans-serif", class: "frame-title" });
    if (kind === "presentation") {
      title.textContent = `${element.slideNumber ?? 1}. ${text || "Präsentation"}`;
    } else appendStyledText(title, element, text, 0);
    group.append(title); return group;
  }
  if (kind === "ellipse") group.append(svgEl("ellipse", { cx: w / 2, cy: h / 2, rx: w / 2, ry: h / 2, fill: color, stroke: "#607567", "stroke-width": 1.5 }));
  else {
    group.append(svgEl("rect", { width: w, height: h, rx: kind === "rectangle" ? 7 : 1, fill: kind === "text" ? "transparent" : color,
      stroke: kind === "rectangle" ? "#607567" : "none", "stroke-width": 1.5 }));
    if (kind === "sticky") group.append(svgEl("path", { d: `M${w - 16},${h} L${w},${h - 16} L${w - 16},${h - 16} Z`, fill: "#263a3420" }));
  }
  const clipId = `clip-${id}`, clip = svgEl("clipPath", { id: clipId });
  if (kind === "ellipse") clip.append(svgEl("ellipse", { cx: w / 2, cy: h / 2, rx: Math.max(1, w / 2 - 8), ry: Math.max(1, h / 2 - 8) }));
  else clip.append(svgEl("rect", { x: 10, y: 8, width: Math.max(1, w - 20), height: Math.max(1, h - 16) }));
  group.append(clip);
  const fontSize = elementFontSize(element), layout = layoutText(element, fontSize);
  const box = textBounds(element), centered = kind === "ellipse";
  const textNode = svgEl("text", { fill: kind === "text" && color !== "#ffffff" ? color : "#304039",
    "font-size": fontSize, "font-weight": element.bold ? 700 : 400, "font-style": element.italic ? "italic" : "normal",
    "font-family": "Arial, sans-serif", "clip-path": `url(#${clipId})`, "text-anchor": centered ? "middle" : "start" });
  const totalHeight = layout.reduce((sum, line) => sum + line.height, 0);
  let baseline = box.y + (centered ? (box.h - totalHeight) / 2 : 0);
  for (const line of layout) {
    baseline += line.height;
    const span = svgEl("tspan", { x: centered ? w / 2 : box.x, y: baseline - line.height * .2 });
    appendStyledText(span, element, text.slice(line.start, line.end), line.start);
    textNode.append(span);
  }
  if (isNoteLike(element) && !text) {
    const placeholder = svgEl("tspan", { x: centered ? w / 2 : box.x, y: centered ? h / 2 + fontSize * .3 : box.y + fontSize, opacity: .45 });
    placeholder.textContent = "XXX"; textNode.append(placeholder);
  }
  group.append(textNode); return group;
}
const measurement = document.createElement("canvas").getContext("2d");
function styleAt(element: BoardElement, index: number, base = elementFontSize(element)): { fontSize: number; bold: boolean; italic: boolean } {
  const style = { fontSize: base, bold: element.bold ?? false, italic: element.italic ?? false };
  for (const range of element.textStyles ?? []) if (index >= range.start && index < range.end) {
    if (range.fontSize !== undefined) style.fontSize = range.fontSize;
    if (range.bold !== undefined) style.bold = range.bold;
    if (range.italic !== undefined) style.italic = range.italic;
  }
  return style;
}
function layoutText(element: BoardElement, base: number) {
  if (!measurement) throw new Error("Textmessung wird vom Browser nicht unterstützt.");
  const lines: { start: number; end: number; height: number }[] = [];
  const maxWidth = textBounds(element).w;
  let start = 0, width = 0, height = base * 1.25;
  for (let index = 0; index < element.text.length; index++) {
    const char = element.text[index]!, style = styleAt(element, index, base);
    measurement.font = `${style.italic ? "italic " : ""}${style.bold ? "bold " : ""}${style.fontSize}px Arial`;
    const advance = measurement.measureText(char).width;
    if (char !== "\n" && width + advance > maxWidth && index > start) {
      const space = element.text.lastIndexOf(" ", index);
      if (space > start) {
        lines.push({ start, end: space, height }); start = space + 1; index = start - 1; width = 0; height = base * 1.25;
        continue;
      }
    }
    if (char === "\n" || (width + advance > maxWidth && index > start)) {
      lines.push({ start, end: index, height }); start = char === "\n" ? index + 1 : index; width = 0; height = base * 1.25;
    }
    if (char !== "\n") { width += advance; height = Math.max(height, style.fontSize * 1.25); }
  }
  lines.push({ start, end: element.text.length, height });
  return lines;
}
function elementFontSize(element: BoardElement): number {
  if (element.fontSize !== undefined) return element.fontSize;
  if (!isNoteLike(element)) return element.kind === "text" ? 21 : element.kind === "frame" ? 17 : 16;
  const box = textBounds(element);
  let low = 6, high = Math.min(64, Math.max(6, Math.min(element.w / 4, element.h / 3)));
  for (let iteration = 0; iteration < 9; iteration++) {
    const middle = (low + high) / 2;
    if (layoutText({ ...element, text: element.text || "XXX" }, middle).reduce((sum, line) => sum + line.height, 0) <= box.h) low = middle;
    else high = middle;
  }
  return Math.floor(low * 10) / 10;
}
function appendStyledText(node: SVGTextElement | SVGTSpanElement, element: BoardElement, text: string, offset: number) {
  const base = elementFontSize(element);
  for (let index = 0; index < text.length;) {
    const style = styleAt(element, offset + index, base), start = index++;
    while (index < text.length && JSON.stringify(styleAt(element, offset + index, base)) === JSON.stringify(style)) index++;
    const span = svgEl("tspan", { "font-size": style.fontSize, "font-weight": style.bold ? 700 : 400, "font-style": style.italic ? "italic" : "normal" });
    span.textContent = text.slice(start, index); node.append(span);
  }
}
function scheduleRender() {
  if (renderPending) return;
  renderPending = true; requestAnimationFrame(() => { renderPending = false; render(); });
}
function renderInkPreview() {
  const preview = el<SVGPathElement>("ink-preview");
  const stroke = gesture?.mode === "draw" ? [...gesture.previews.values()][0] : undefined;
  if (stroke?.kind !== "stroke" || !gesture?.points.length) { preview.removeAttribute("d"); return; }
  const points = gesture.straightLine ?? gesture.points;
  preview.setAttribute("d", points.length === 1 ? `M${points[0]!.x},${points[0]!.y} l.01,0` :
    points.map((point, index) => `${index ? "L" : "M"}${point.x},${point.y}`).join(" "));
  preview.setAttribute("stroke", stroke.color);
  preview.setAttribute("stroke-width", String(stroke.strokeWidth ?? 4));
}
function scheduleInkPreview() {
  if (inkFramePending) return;
  inkFramePending = true;
  requestAnimationFrame(() => { inkFramePending = false; renderInkPreview(); });
}
function clearLineHold(active: Gesture) {
  if (active.lineHold) clearTimeout(active.lineHold.timer);
  delete active.lineHold;
}
function updateLineHold(active: Gesture, point: Point) {
  if (active.lineHold && distance(active.lineHold.anchor, point) * view.zoom <= LINE_HOLD_RADIUS) return;
  clearLineHold(active); delete active.straightLine;
  if (active.points.length < 2) return;
  const anchor = { ...point }, points = active.points, pointCount = points.length;
  const timer = setTimeout(() => {
    if (gesture !== active || active.lineHold?.timer !== timer || active.boardId !== currentBoard?.id || tool !== "stroke" || presentation) return;
    const line = recognizeLine([...points.slice(0, pointCount), anchor], view.zoom);
    if (!line) return;
    active.straightLine = line; scheduleInkPreview();
  }, LINE_HOLD_MS);
  active.lineHold = { anchor, timer };
}
function render() {
  updateView();
  const displayed = new Map(elements);
  if (inlineEdit) displayed.set(inlineEdit.original.id, inlineEdit.original);
  for (const [id, stroke] of pendingInk) displayed.set(id, stroke);
  for (const [id, preview] of gesture?.previews ?? []) {
    if (gesture?.mode !== "draw" || preview.kind !== "stroke") displayed.set(id, preview);
  }
  for (const id of gesture?.erased.keys() ?? []) displayed.delete(id);
  layer.replaceChildren(...ordered(displayed).filter((element) => !presentation || element.kind !== "presentation").map((element) => {
    const node = drawElement(element, displayed);
    if (inlineEdit?.original.id === element.id && element.kind === "ellipse") node.querySelector("text")?.setAttribute("visibility", "hidden");
    if (pendingInk.has(element.id)) node.setAttribute("pointer-events", "none");
    return node;
  }));
  const presentationFrame = presentation?.frameId ? displayed.get(presentation.frameId) : undefined;
  if (presentationFrame) {
    const clip = el<SVGRectElement>("presentation-clip-rect");
    for (const [key, value] of Object.entries({ x: presentationFrame.x, y: presentationFrame.y, width: presentationFrame.w, height: presentationFrame.h })) clip.setAttribute(key, String(value));
    layer.setAttribute("clip-path", "url(#presentation-clip)");
  } else layer.removeAttribute("clip-path");
  renderInkPreview();
  selectionLayer.replaceChildren();
  for (const id of selected) {
    const element = displayed.get(id); if (!element) continue;
    const b = bounds(resolveArrow(element, displayed)), pad = 5 / view.zoom;
    selectionLayer.append(svgEl("rect", { x: b.x - pad, y: b.y - pad, width: b.w + pad * 2, height: b.h + pad * 2, fill: "none",
      stroke: "#4b8064", "stroke-width": 1.5 / view.zoom, "stroke-dasharray": `${5 / view.zoom} ${3 / view.zoom}`, "pointer-events": "none" }));
    if (selected.size === 1 && (tool === "select" || tool === "lasso") && !element.locked) {
      const shown = resolveArrow(element, displayed);
      selectionLayer.append(svgEl("rect", { x: shown.x + shown.w - 5 / view.zoom, y: shown.y + shown.h - 5 / view.zoom, width: 10 / view.zoom,
        height: 10 / view.zoom, fill: "white", stroke: "#4b8064", "stroke-width": 1.5 / view.zoom, "data-resize": id, class: "resize-handle" }));
    }
  }
  if (selected.size > 1 && (tool === "select" || tool === "lasso")) {
    const members = [...moveIds(selected)].map((id) => displayed.get(id)).filter((element) => element !== undefined);
    if (members.length && members.every((element) => !element.locked)) {
      const b = unionBounds(members);
      selectionLayer.append(svgEl("rect", { x: b.x, y: b.y, width: b.w, height: b.h, fill: "none", stroke: "#4b8064", "stroke-width": 1.5 / view.zoom, "pointer-events": "none" }));
      selectionLayer.append(svgEl("rect", { x: b.x + b.w - 5 / view.zoom, y: b.y + b.h - 5 / view.zoom,
        width: 10 / view.zoom, height: 10 / view.zoom, fill: "white", stroke: "#4b8064", "data-resize": "selection", class: "resize-handle" }));
    }
  }
  if (gesture?.mode === "lasso") selectionLayer.append(svgEl("polygon", { points: gesture.points.map((p) => `${p.x},${p.y}`).join(" "),
    fill: "#4b80641a", stroke: "#4b8064", "stroke-width": 1 / view.zoom, "pointer-events": "none" }));
  if (gesture?.mode === "marquee") {
    selectionLayer.append(svgEl("rect", { x: Math.min(gesture.start.x, gesture.end.x), y: Math.min(gesture.start.y, gesture.end.y),
      width: Math.abs(gesture.end.x - gesture.start.x), height: Math.abs(gesture.end.y - gesture.start.y),
      fill: "#4b80641a", stroke: "#4b8064", "stroke-width": 1 / view.zoom, "pointer-events": "none" }));
  }
  renderPresence(); renderFrames(); renderSearch(); positionObjectToolbar();
  updatePresentation();
  el("canvas-hint").hidden = !currentBoard || elements.size > 0 || pendingInk.size > 0;
}
function renderPresence() {
  presenceLayer.replaceChildren();
  for (const presence of presences.values()) {
    if (presence.clientId === clientId && presence.userId === user?.id) continue;
    const colors = ["#7754a5", "#b86430", "#3979ab", "#40846a", "#b44d76"];
    const color = colors[[...presence.userId].reduce((sum, char) => sum + char.charCodeAt(0), 0) % colors.length]!;
    const group = svgEl("g", { transform: `translate(${presence.x},${presence.y}) scale(${1 / view.zoom})`, "data-presence": presence.id });
    group.append(svgEl("path", { d: "M0 0 L0 20 L5 15 L9 24 L13 22 L9 13 L17 13 Z", fill: color, stroke: "white", "stroke-width": 1 }));
    group.append(svgEl("rect", { x: 14, y: 22, width: presence.username.length * 7 + 14, height: 23, rx: 5, fill: color }));
    const name = svgEl("text", { x: 21, y: 38, fill: "white", "font-size": 12, "font-family": "Arial, sans-serif" });
    name.textContent = presence.username; group.append(name); presenceLayer.append(group);
  }
}
function renderFrames() {
  const frames = [...elements.values()].filter((element) => element.kind === "frame").concat(presentationFrames());
  const signature = JSON.stringify([currentBoard?.id, frames.map((frame) => [frame.id, frame.text, frame.slideNumber])]);
  if (signature === frameListSignature) return;
  frameListSignature = signature;
  const list = el("frame-list"); list.replaceChildren();
  for (const frame of frames) {
    const button = document.createElement("button"); button.textContent = `${frame.kind === "presentation" ? `${frame.slideNumber ?? 1}. ` : ""}${frame.text || "Rahmen"}`; button.title = button.textContent;
    button.addEventListener("click", () => { const current = elements.get(frame.id); if (current && choose(new Set([frame.id]))) fitElements([current]); }); list.append(button);
  }
}
function renderSearch() {
  const query = el<HTMLInputElement>("board-search").value.trim().toLocaleLowerCase("de");
  const signature = JSON.stringify([currentBoard?.id, query, [...elements.values()].map(({ id, text, kind }) => [id, text, kind])]);
  if (signature === searchSignature) return;
  searchSignature = signature;
  const list = el("search-results"); list.replaceChildren();
  if (!query || !currentBoard) return;
  const matches = ordered(elements).filter((element) => `${element.text} ${kinds[element.kind]}`.toLocaleLowerCase("de").includes(query));
  const count = document.createElement("p"); count.textContent = `${matches.length} Treffer${matches.length > 50 ? " (erste 50 angezeigt)" : ""}`;
  list.append(count);
  for (const element of matches.slice(0, 50)) {
    const button = document.createElement("button");
    button.textContent = `${kinds[element.kind]}: ${element.text || "Ohne Text"}`; button.title = button.textContent;
    button.addEventListener("click", () => {
      const current = elements.get(element.id);
      if (current && choose(new Set([current.id]))) { setTool("select"); fitElements([current]); }
    });
    list.append(button);
  }
}
function positionInlineEditor() {
  if (!inlineEdit || inlineEditor.hidden) return;
  const element = inlineEdit.original;
  const ellipse = element.kind === "ellipse", box = textBounds(element), fontSize = elementFontSize(element);
  inlineEditor.classList.toggle("ellipse-editor", ellipse);
  inlineEditor.style.left = `${(element.x - view.x + (ellipse ? box.x : 0)) * view.zoom}px`;
  inlineEditor.style.top = `${(element.y - view.y + (ellipse ? box.y : 0) - (element.kind === "frame" || element.kind === "presentation" ? 50 : 0)) * view.zoom}px`;
  inlineEditor.style.width = `${(ellipse ? box.w : element.w) * view.zoom}px`;
  inlineEditor.style.height = `${(element.kind === "frame" || element.kind === "presentation" ? 46 : ellipse ? box.h : element.h) * view.zoom}px`;
  inlineEditor.style.fontSize = `${elementFontSize(element) * view.zoom}px`;
  inlineEditor.style.fontWeight = element.bold ? "700" : "400";
  inlineEditor.style.fontStyle = element.italic ? "italic" : "normal";
  inlineEditor.style.lineHeight = `${elementFontSize(element) * 1.25 * view.zoom}px`;
  const textHeight = layoutText(element, fontSize).reduce((sum, line) => sum + line.height, 0);
  inlineEditor.style.padding = ellipse ? `${Math.max(0, (box.h - textHeight) / 2) * view.zoom}px 0 0` : `${10 * view.zoom}px ${16 * view.zoom}px`;
  inlineEditor.style.textAlign = ellipse ? "center" : "left";
}
function beginInlineEdit(id: string) {
  const original = elements.get(id);
  if (!original || !currentBoard || busy || inlineEdit || presentation || ["arrow", "stroke", "image"].includes(original.kind)) return;
  if (original.locked) { notify("Das Objekt ist gesperrt. Zum Bearbeiten zuerst entsperren."); return; }
  if (inspectorDirty) {
    if (!discardDraft()) return;
    inspectorDirty = false; updateInspector(true);
  }
  inlineEdit = { original: { ...original }, boardId: currentBoard.id, saving: false };
  inlineEditor.value = original.text; inlineEditor.disabled = false;
  inlineEditor.style.backgroundColor = original.kind === "text" ? "#ffffff" : original.color;
  inlineEditor.hidden = false; positionInlineEditor(); inlineEditor.focus(); inlineEditor.select();
  render(); updateObjectToolbar();
}
async function finishInlineEdit() {
  const edit = inlineEdit;
  if (!edit || edit.saving) return;
  if (currentBoard?.id !== edit.boardId) throw new Error("Board wurde gewechselt. Der Text konnte nicht gespeichert werden.");
  if (sameContent(editedText(edit.original, inlineEditor.value), elements.get(edit.original.id) ?? null)) {
    inlineEdit = null; inlineEditor.hidden = true; render(); updateInspector(); return;
  }
  edit.saving = true; inlineEditor.disabled = true;
  try {
    await saveElements([editedText(edit.original, inlineEditor.value)]);
    inlineEdit = null; inlineEditor.hidden = true; inspectorDirty = false; render(); updateInspector(true);
  } catch (error) {
    inlineEditor.disabled = false; inlineEditor.focus();
    throw error;
  } finally { edit.saving = false; }
}
inlineEditor.addEventListener("blur", (event) => {
  if (event.relatedTarget instanceof Node && objectToolbar.contains(event.relatedTarget)) return;
  run(finishInlineEdit);
});
inlineEditor.addEventListener("input", () => {
  if (inlineEdit) {
    inlineEdit.original = editedText(inlineEdit.original, inlineEditor.value);
    positionInlineEditor();
  }
});
inlineEditor.addEventListener("keydown", (event) => {
  if (event.isComposing || inlineEdit?.saving) return;
  if (event.key === "Escape") {
    event.preventDefault(); inlineEdit = null; inlineEditor.hidden = true; render(); updateInspector(); canvas.focus();
  } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault(); run(finishInlineEdit);
  }
});
function positionObjectToolbar() {
  const element = inlineEdit?.original ?? singleSelected();
  objectToolbar.hidden = !element || presentation !== null || ["stroke", "arrow", "image"].includes(element.kind) || Boolean(element.locked);
  if (!element || objectToolbar.hidden) return;
  const area = el("canvas-area"), frame = element.kind === "frame" || element.kind === "presentation";
  objectToolbar.style.left = `${Math.max(6, Math.min((element.x - view.x) * view.zoom, area.clientWidth - objectToolbar.offsetWidth - 6))}px`;
  objectToolbar.style.top = `${Math.max(6, Math.min((element.y - view.y - (frame ? 50 : 0)) * view.zoom - objectToolbar.offsetHeight - 8,
    area.clientHeight - objectToolbar.offsetHeight - 6))}px`;
}
function updateObjectToolbar() {
  const element = inlineEdit?.original ?? singleSelected();
  positionObjectToolbar();
  if (!element) return;
  const start = inlineEdit ? inlineEditor.selectionStart : 0, style = styleAt(element, start);
  const size = el<HTMLInputElement>("text-size");
  if (document.activeElement !== size) size.value = String(style.fontSize);
  el("text-auto").hidden = !isNoteLike(element);
  el("text-auto").setAttribute("aria-pressed", String(element.fontSize === undefined));
  for (const field of ["bold", "italic"] as const) el(`text-${field}`).setAttribute("aria-pressed", String(style[field]));
  const slide = el<HTMLInputElement>("slide-number");
  slide.closest("label")!.hidden = element.kind !== "presentation";
  if (document.activeElement !== slide) slide.value = String(element.slideNumber ?? 1);
  el("object-comment").hidden = !isNoteLike(element);
  el<HTMLInputElement>("object-color").value = element.color;
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-object-color]")) {
    button.setAttribute("aria-pressed", String(button.dataset.objectColor === element.color));
    button.disabled = busy > 0 || Boolean(element.locked);
  }
  for (const [id, disabled] of [["text-smaller", style.fontSize <= 6], ["text-larger", style.fontSize >= 200]] as const) {
    el<HTMLButtonElement>(id).disabled = disabled || busy > 0 || Boolean(element.locked);
  }
}
async function formatText(format: { fontSize?: number; bold?: boolean; italic?: boolean }, auto = false) {
  if (busy) throw new Error("Bitte zuerst die laufende Änderung speichern.");
  const element = inlineEdit?.original ?? singleSelected();
  if (!element || element.locked) return;
  let updated = { ...element };
  if (inlineEdit) updated = editedText(updated, inlineEditor.value);
  const start = inlineEdit ? inlineEditor.selectionStart : 0, end = inlineEdit ? inlineEditor.selectionEnd : 0;
  if (auto) {
    delete updated.fontSize;
    updated.textStyles = (updated.textStyles ?? []).map((style) => { const copy = { ...style }; delete copy.fontSize; return copy; });
  } else if (start !== end && (start !== 0 || end !== updated.text.length)) {
    updated.textStyles = [...(updated.textStyles ?? []), { start, end, ...format }];
  } else {
    Object.assign(updated, format);
    updated.textStyles = (updated.textStyles ?? []).map((style) => {
      const copy = { ...style };
      if (format.fontSize !== undefined) delete copy.fontSize;
      if (format.bold !== undefined) delete copy.bold;
      if (format.italic !== undefined) delete copy.italic;
      return copy;
    });
  }
  parseElement(updated);
  if (inlineEdit) { inlineEdit.original = updated; positionInlineEditor(); updateObjectToolbar(); inlineEditor.focus(); inlineEditor.setSelectionRange(start, end); }
  else { await saveElements([updated]); updateObjectToolbar(); }
}
objectToolbar.addEventListener("pointerdown", (event) => {
  if (event.target instanceof Element && event.target.closest("button")) event.preventDefault();
});
objectToolbar.addEventListener("focusout", (event) => {
  if (event.relatedTarget instanceof Node && (objectToolbar.contains(event.relatedTarget) || event.relatedTarget === inlineEditor)) return;
  run(finishInlineEdit);
});
el("text-size").addEventListener("change", () => run(() => formatText({ fontSize: Number(el<HTMLInputElement>("text-size").value) })));
for (const [id, delta] of [["text-smaller", -1], ["text-larger", 1]] as const) el(id).addEventListener("click", () => run(async () => {
  const element = inlineEdit?.original ?? singleSelected(); if (!element) return;
  const size = styleAt(element, inlineEdit ? inlineEditor.selectionStart : 0).fontSize;
  await formatText({ fontSize: Math.max(6, Math.min(200, delta > 0 ? Math.floor(size) + 1 : Math.ceil(size) - 1)) });
}));
el("text-auto").addEventListener("click", () => run(() => formatText({}, true)));
for (const field of ["bold", "italic"] as const) el(`text-${field}`).addEventListener("click", () => {
  const element = inlineEdit?.original ?? singleSelected(); if (!element) return;
  const style = styleAt(element, inlineEdit ? inlineEditor.selectionStart : 0);
  run(() => formatText({ [field]: !style[field] }));
});
inlineEditor.addEventListener("select", updateObjectToolbar);
async function setObjectColor(color: string) {
  if (busy) throw new Error("Bitte zuerst die laufende Änderung speichern.");
  const element = inlineEdit?.original ?? singleSelected(); if (!element) return;
  if (element.locked) throw new Error("Das Objekt ist gesperrt. Zum Bearbeiten zuerst entsperren.");
  const updated = { ...element, color }; parseElement(updated);
  if (inlineEdit) { inlineEdit.original = updated; inlineEditor.style.backgroundColor = updated.color; render(); updateObjectToolbar(); }
  else await saveElements([updated]);
}
el("object-color").addEventListener("input", () => run(() => setObjectColor(el<HTMLInputElement>("object-color").value)));
for (const color of objectColors) {
  const button = document.createElement("button"); button.className = "object-preset"; button.dataset.objectColor = color;
  button.style.backgroundColor = color; button.title = `Farbe ${color}`; button.setAttribute("aria-label", `Objektfarbe ${color}`);
  button.setAttribute("aria-pressed", "false"); button.addEventListener("click", () => run(() => setObjectColor(color)));
  el("object-presets").append(button);
}
el("slide-number").addEventListener("change", () => run(async () => {
  const element = inlineEdit?.original ?? singleSelected(); if (!element) return;
  const updated = { ...element, slideNumber: Number(el<HTMLInputElement>("slide-number").value) }; parseElement(updated);
  if (inlineEdit) inlineEdit.original = updated; else await saveElements([updated]);
}));
el("object-comment").addEventListener("click", () => run(async () => {
  if (inlineEdit) await finishInlineEdit();
  if (el("inspector").hidden) el("note-comments").hidden = !el("note-comments").hidden;
  if (!el("inspector").hidden || !el("note-comments").hidden) el<HTMLTextAreaElement>("comment-text").focus();
}));
const toolbarCommands = ["undo", "redo", "select", "lasso", "sticky", "text", "rectangle", "ellipse",
  "arrow", "stroke", "eraser", "point-eraser", "frame", "presentation", "delete-element"] as const;
const defaultQuickTools = ["undo", "redo", "select", "sticky", "text", "rectangle", "arrow", "stroke", "eraser", "delete-element"];
const toolbarButtons = new Map<string, HTMLButtonElement>();
let quickTools = new Set(defaultQuickTools), toolbarHorizontal = false;
const toolbarStorageKey = "uniboard-toolbar-v1";

function saveToolbarPreferences() {
  localStorage.setItem(toolbarStorageKey, JSON.stringify({ horizontal: toolbarHorizontal, quickTools: [...quickTools] }));
}
function updateToolbarPreferences() {
  const toolbar = el("toolbar"), menu = el("extra-tools");
  toolbar.classList.toggle("horizontal", toolbarHorizontal);
  toolbar.setAttribute("aria-orientation", toolbarHorizontal ? "horizontal" : "vertical");
  el("toolbar-orientation").textContent = toolbarHorizontal ? "↕" : "↔";
  const orientationLabel = toolbarHorizontal ? "Vertikal ausrichten" : "Horizontal ausrichten";
  el("toolbar-orientation").setAttribute("aria-label", orientationLabel);
  el("toolbar-orientation").title = `Werkzeugleiste ${toolbarHorizontal ? "vertikal" : "horizontal"} ausrichten`;
  for (const key of toolbarCommands) {
    const button = toolbarButtons.get(key);
    if (!button) throw new Error(`Werkzeug fehlt: ${key}`);
    (quickTools.has(key) ? el("quick-tools") : menu).append(button);
    el<HTMLInputElement>(`quick-${key}`).checked = quickTools.has(key);
  }
  el<HTMLButtonElement>("more-tools").disabled = !menu.childElementCount;
  const secondaryTool = menu.querySelector<HTMLButtonElement>(`[data-tool="${tool}"]`);
  el("more-tools").classList.toggle("active", Boolean(secondaryTool));
  el("more-tools").title = secondaryTool ? `Weitere Werkzeuge · ${secondaryTool.getAttribute("aria-label")} aktiv` : "Weitere Werkzeuge";
  positionToolbar();
}
function initializeToolbarPreferences() {
  for (const key of toolbarCommands) {
    const button = ["undo", "redo", "delete-element"].includes(key)
      ? el<HTMLButtonElement>(key) : document.querySelector<HTMLButtonElement>(`button[data-tool="${key}"]`);
    if (!button) throw new Error(`Werkzeug fehlt: ${key}`);
    toolbarButtons.set(key, button);
    if (!button.querySelector(".tool-label")) {
      const text = document.createElement("span"); text.className = "tool-label";
      text.textContent = button.getAttribute("aria-label"); button.append(text);
    }
    const label = document.createElement("label"); label.className = "checkbox-label";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox"; checkbox.id = `quick-${key}`;
    label.append(checkbox, document.createTextNode(button.getAttribute("aria-label") ?? key));
    el("toolbar-choices").append(label);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) quickTools.add(key); else quickTools.delete(key);
      updateToolbarPreferences();
      try { saveToolbarPreferences(); } catch (error) { report(error); }
    });
  }
  try {
    const raw = localStorage.getItem(toolbarStorageKey);
    if (raw !== null) {
      const saved: unknown = JSON.parse(raw);
      if (!isRecord(saved) || typeof saved.horizontal !== "boolean" || !Array.isArray(saved.quickTools) ||
          !saved.quickTools.every((key: unknown) => typeof key === "string" && toolbarButtons.has(key))) {
        throw new Error("Gespeicherte Werkzeugleisten-Einstellungen sind ungültig. Bitte über das Zahnrad zurücksetzen.");
      }
      toolbarHorizontal = saved.horizontal;
      quickTools = new Set<string>(saved.quickTools);
    }
  } catch (error) { report(error); }
  updateToolbarPreferences();
}
function positionToolbar() {
  const toolbar = el("toolbar"), area = el("canvas-area");
  if (toolbar.hidden) return;
  const panels = [el("drawing-options"), el("extra-tools"), el("toolbar-settings")].filter((panel) =>
    panel.hasAttribute("popover") ? panel.matches(":popover-open") : !panel.hidden);
  for (const panel of panels) {
    panel.style.maxWidth = `${Math.max(1, area.clientWidth - (toolbarHorizontal ? 16 : toolbar.offsetWidth + 24))}px`;
    panel.style.maxHeight = `${Math.max(1, area.clientHeight - (toolbarHorizontal ? toolbar.offsetHeight + 24 : 16))}px`;
  }
  const panelWidth = Math.max(0, ...panels.map((panel) => panel.offsetWidth));
  const panelHeight = Math.max(0, ...panels.map((panel) => panel.offsetHeight));
  const width = toolbarHorizontal ? Math.max(toolbar.offsetWidth, panelWidth) : toolbar.offsetWidth + (panels.length ? panelWidth + 8 : 0);
  const height = toolbarHorizontal ? toolbar.offsetHeight + (panels.length ? panelHeight + 8 : 0) : Math.max(toolbar.offsetHeight, panelHeight);
  const left = Math.max(8, Math.min(toolbarPosition?.x ?? toolbar.offsetLeft, area.clientWidth - width - 8));
  const top = Math.max(8, Math.min(toolbarPosition?.y ?? toolbar.offsetTop, area.clientHeight - height - 8));
  toolbarPosition = { x: left, y: top };
  toolbar.style.left = `${left}px`; toolbar.style.top = `${top}px`;
  const rect = area.getBoundingClientRect();
  for (const panel of panels) {
    const fixed = panel.hasAttribute("popover");
    panel.style.left = `${(fixed ? rect.left : 0) + left + (toolbarHorizontal ? 0 : toolbar.offsetWidth + 8)}px`;
    panel.style.top = `${(fixed ? rect.top : 0) + top + (toolbarHorizontal ? toolbar.offsetHeight + 8 : 0)}px`;
  }
}
for (const id of ["extra-tools", "toolbar-settings"]) el(id).addEventListener("toggle", () => {
  if (el(id).matches(":popover-open")) el("drawing-options").hidden = true;
  else el("drawing-options").hidden = !currentBoard || !["stroke", "eraser", "point-eraser", "arrow"].includes(tool) ||
    ["extra-tools", "toolbar-settings"].some((menu) => el(menu).matches(":popover-open"));
  positionToolbar();
});
el("extra-tools").addEventListener("click", (event) => {
  if (event.target instanceof Element && event.target.closest("button")) {
    el("extra-tools").hidePopover(); el<HTMLButtonElement>("more-tools").focus();
  }
});
el("toolbar-orientation").addEventListener("click", () => {
  toolbarHorizontal = !toolbarHorizontal; updateToolbarPreferences();
  try { saveToolbarPreferences(); } catch (error) { report(error); }
});
el("toolbar-reset").addEventListener("click", () => {
  quickTools = new Set(defaultQuickTools); toolbarHorizontal = false; updateToolbarPreferences();
  try { saveToolbarPreferences(); } catch (error) { report(error); }
});
for (const id of ["help-button", "logout"]) el(id).addEventListener("click", () => el("workspace-menu").hidePopover());
const toolbarGrip = el<HTMLButtonElement>("toolbar-grip");
const viewGrip = el<HTMLButtonElement>("view-grip");
let viewDrag: { pointerId: number; x: number; y: number; left: number; top: number } | null = null;
viewGrip.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  const controls = el("view-controls"), rect = controls.getBoundingClientRect(), area = el("canvas-area").getBoundingClientRect();
  viewDrag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left - area.left, top: rect.top - area.top };
  viewGrip.setPointerCapture(event.pointerId); event.preventDefault();
});
viewGrip.addEventListener("pointermove", (event) => {
  if (viewDrag?.pointerId !== event.pointerId) return;
  const controls = el("view-controls"), area = el("canvas-area");
  controls.style.left = `${Math.max(6, Math.min(viewDrag.left + event.clientX - viewDrag.x, area.clientWidth - controls.offsetWidth - 6))}px`;
  controls.style.top = `${Math.max(6, Math.min(viewDrag.top + event.clientY - viewDrag.y, area.clientHeight - controls.offsetHeight - 6))}px`;
  controls.style.bottom = "auto";
});
for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) viewGrip.addEventListener(name, () => { viewDrag = null; });
viewGrip.addEventListener("dblclick", () => {
  const controls = el("view-controls"); controls.style.removeProperty("top"); controls.style.removeProperty("left"); controls.style.removeProperty("bottom");
});
toolbarGrip.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || !event.isPrimary) return;
  const rect = el("toolbar").getBoundingClientRect(), area = el("canvas-area").getBoundingClientRect();
  toolbarDrag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, start: { x: rect.left - area.left, y: rect.top - area.top } };
  toolbarGrip.setPointerCapture(event.pointerId); event.preventDefault();
});
toolbarGrip.addEventListener("pointermove", (event) => {
  if (!toolbarDrag || toolbarDrag.pointerId !== event.pointerId) return;
  toolbarPosition = { x: toolbarDrag.start.x + event.clientX - toolbarDrag.x, y: toolbarDrag.start.y + event.clientY - toolbarDrag.y };
  positionToolbar();
});
function endToolbarDrag(event: PointerEvent) {
  if (toolbarDrag?.pointerId !== event.pointerId) return;
  toolbarDrag = null;
  if (toolbarGrip.hasPointerCapture(event.pointerId)) toolbarGrip.releasePointerCapture(event.pointerId);
}
toolbarGrip.addEventListener("pointerup", endToolbarDrag);
toolbarGrip.addEventListener("pointercancel", endToolbarDrag);
toolbarGrip.addEventListener("lostpointercapture", () => { toolbarDrag = null; });
toolbarGrip.addEventListener("dblclick", () => {
  toolbarPosition = null;
  for (const property of ["left", "top", "transform"]) el("toolbar").style.removeProperty(property);
  positionToolbar();
});
toolbarGrip.addEventListener("keydown", (event) => {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
  event.preventDefault(); event.stopPropagation();
  const rect = el("toolbar").getBoundingClientRect(), area = el("canvas-area").getBoundingClientRect();
  toolbarPosition = { x: rect.left - area.left + (event.key === "ArrowRight" ? 20 : event.key === "ArrowLeft" ? -20 : 0),
    y: rect.top - area.top + (event.key === "ArrowDown" ? 20 : event.key === "ArrowUp" ? -20 : 0) };
  positionToolbar();
});
el("toggle-sidebar").addEventListener("click", () => {
  const hidden = el("workspace").classList.toggle("sidebar-hidden");
  el("toggle-sidebar").setAttribute("aria-pressed", String(hidden));
  el("toggle-sidebar").setAttribute("aria-expanded", String(!hidden)); scheduleRender();
});
el("toggle-inspector").addEventListener("click", () => run(async () => {
  if (inlineEdit) await finishInlineEdit();
  inspectorHidden = !inspectorHidden;
  updateInspector();
}));
el("board-search").addEventListener("input", renderSearch);

function singleSelected() { return selected.size === 1 ? elements.get([...selected][0]!) : undefined; }
function updateInspector(force = false) {
  const element = singleSelected(), hasSelection = selected.size > 0;
  const hasLocked = [...selected].some((id) => elements.get(id)?.locked);
  el("inspector").hidden = !currentBoard || inspectorHidden || Boolean(inlineEdit);
  const inspectorVisible = !el("inspector").hidden;
  el("toggle-inspector").setAttribute("aria-pressed", String(inspectorVisible));
  el("toggle-inspector").setAttribute("aria-expanded", String(inspectorVisible));
  el("toggle-inspector").title = inspectorVisible ? "Eigenschaften ausblenden" : "Eigenschaften der Auswahl anzeigen";
  updateObjectToolbar();
  if (!isNoteLike(element) || inspectorVisible) el("note-comments").hidden = true;
  const commentHost = isNoteLike(element) && !inspectorVisible ? el("note-comments") : el("inspector");
  if (el("comments-section").parentElement !== commentHost) commentHost.append(el("comments-section"));
  el("selection-kind").textContent = element ? `${kinds[element.kind]}${element.locked ? " · gesperrt" : ""}` :
    hasSelection ? `${selected.size} Objekte` : "Eigenschaften";
  const textEditable = Boolean(element && !element.locked && !["arrow", "stroke", "image"].includes(element.kind));
  el("text-field").hidden = !textEditable; el("apply-text").hidden = !textEditable;
  el("colors").hidden = !hasSelection || element?.kind === "image";
  el("color-label").hidden = el("colors").hidden; el("comments-section").hidden = !element;
  el("inspector-hint").textContent = hasLocked ? "Gesperrte Objekte zuerst links unter „Auswahl und Anordnung“ entsperren." :
    element ? "Doppelklick bearbeitet Text direkt. Rechts ziehen verschiebt die Ansicht. Textentwürfe hier mit „Übernehmen“ speichern." :
      hasSelection ? "Umschalt + Klick erweitert die Auswahl. Gruppieren und Ausrichten findest du links." :
        "Wähle ein Objekt auf dem Board aus, um hier seinen Text, seine Farbe und Kommentare zu bearbeiten.";
  textInput.disabled = busy > 0;
  for (const id of ["copy-selection", "duplicate-selection"]) el<HTMLButtonElement>(id).disabled = !hasSelection || busy > 0;
  el<HTMLButtonElement>("delete-element").disabled = !hasSelection || busy > 0 || hasLocked;
  el<HTMLButtonElement>("group-selection").disabled = selected.size < 2 || busy > 0 || hasLocked;
  el<HTMLButtonElement>("ungroup-selection").disabled = ![...selected].some((id) => elements.get(id)?.groupId) || busy > 0 || hasLocked;
  for (const id of ["lock-selection", "bring-front", "send-back"]) el<HTMLButtonElement>(id).disabled = !hasSelection || busy > 0 || hasLocked;
  el<HTMLButtonElement>("unlock-selection").disabled = !hasLocked || busy > 0;
  el<HTMLButtonElement>("paste-selection").disabled = !clipboard.length || !currentBoard || busy > 0;
  el<HTMLButtonElement>("undo").disabled = !undoStack.length || busy > 0 || pendingInk.size > 0;
  el<HTMLButtonElement>("redo").disabled = !redoStack.length || busy > 0 || pendingInk.size > 0;
  el<HTMLButtonElement>("apply-text").disabled = busy > 0;
  for (const button of document.querySelectorAll<HTMLButtonElement>(".color")) button.disabled = busy > 0 || hasLocked;
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-layout]")) button.disabled = selected.size < 2 || busy > 0 || hasLocked;
  if (!element) { inspectorId = null; inspectorDirty = false; renderComments(); updateTimer(); return; }
  if (force || inspectorId !== element.id || !inspectorDirty) {
    textInput.value = element.text; inspectorVersion = element.version; inspectorId = element.id; inspectorDirty = false;
  }
  fillColor = element.color;
  for (const button of document.querySelectorAll<HTMLButtonElement>(".color")) button.classList.toggle("active", button.dataset.color === element.color);
  renderComments(); updateTimer();
}
function renderComments() {
  const element = singleSelected(), list = el("comment-list"); list.replaceChildren();
  const related = element ? [...comments.values()].filter((comment) => comment.elementId === element.id) : [];
  el("comment-count").textContent = `(${related.length})`;
  for (const comment of related) {
    const container = document.createElement("article"); container.className = "comment";
    const author = document.createElement("strong"); author.textContent = comment.author + (comment.imported ? " (Import)" : "");
    const time = document.createElement("time"); time.textContent = new Date(comment.createdAt).toLocaleString("de-DE");
    const text = document.createElement("p"); text.textContent = comment.text;
    container.append(author, time, text);
    if (user?.admin || (!comment.imported && comment.userId === user?.id)) {
      const remove = document.createElement("button"); remove.textContent = "Löschen"; remove.type = "button";
      remove.addEventListener("click", () => run(async () => {
        if (!currentBoard) return;
        const boardId = currentBoard.id;
        await api(`/boards/${boardId}/comments/${comment.id}`, "DELETE", {});
        if (currentBoard?.id === boardId) { acceptChange({ type: "comment-delete", boardId, id: comment.id }); renderComments(); }
      })); container.append(remove);
    }
    list.append(container);
  }
}
function showHoverComments(id: string | null) {
  hoveredId = id;
  const popover = el("comment-hover"), related = id ? [...comments.values()].filter((comment) => comment.elementId === id) : [];
  popover.hidden = !related.length || presentation !== null || Boolean(gesture); popover.replaceChildren();
  if (popover.hidden) return;
  for (const comment of related) {
    const line = document.createElement("p"); line.textContent = `${comment.author}: ${comment.text}`; popover.append(line);
  }
  const element = id ? elements.get(id) : undefined;
  if (element) {
    const area = el("canvas-area");
    popover.style.left = `${Math.max(6, Math.min((element.x + element.w - view.x) * view.zoom + 8, area.clientWidth - 280))}px`;
    popover.style.top = `${Math.max(6, Math.min((element.y - view.y) * view.zoom, area.clientHeight - popover.offsetHeight - 6))}px`;
  }
}
canvas.addEventListener("pointerover", (event) => {
  if (!(event.target instanceof Element)) return;
  const id = event.target.closest("[data-id]")?.getAttribute("data-id") ?? null;
  if (id !== hoveredId) showHoverComments(isNoteLike(elements.get(id ?? "")) ? id : null);
});
canvas.addEventListener("pointerout", (event) => {
  if (event.relatedTarget instanceof Element && event.relatedTarget.closest("[data-id]")?.getAttribute("data-id") === hoveredId) return;
  showHoverComments(null);
});
function choose(ids: Set<string>) {
  const changed = selected.size !== ids.size || [...selected].some((id) => !ids.has(id));
  if (changed && !discardDraft()) return false;
  if (changed) { inspectorDirty = false; el<HTMLTextAreaElement>("comment-text").value = ""; }
  selected = ids; updateInspector(); render(); return true;
}
function expandGroups(ids: Set<string>) {
  const result = new Set(ids);
  const groups = new Set([...ids].map((id) => elements.get(id)?.groupId).filter((id) => id !== undefined));
  for (const element of elements.values()) if (element.groupId && groups.has(element.groupId)) result.add(element.id);
  return result;
}
function moveIds(ids: Set<string>) {
  let result = expandGroups(ids), previous = -1;
  while (previous !== result.size) {
    previous = result.size;
    for (const id of [...result]) {
      const frame = elements.get(id);
      if (frame) for (const element of elements.values()) if (movesWith(frame, resolveArrow(element, elements), elements)) result.add(element.id);
    }
    result = expandGroups(result);
  }
  return result;
}
function setTool(next: Tool) {
  if (el("extra-tools").matches(":popover-open")) {
    el("extra-tools").hidePopover();
    el<HTMLButtonElement>("more-tools").focus();
  }
  const secondaryTool = document.querySelector<HTMLButtonElement>(`#extra-tools [data-tool="${next}"]`);
  el("more-tools").classList.toggle("active", Boolean(secondaryTool));
  el("more-tools").title = secondaryTool
    ? `Weitere Werkzeuge · ${secondaryTool.getAttribute("aria-label")} aktiv`
    : "Weitere Werkzeuge";
  if (gesture && next !== "stroke") { clearLineHold(gesture); delete gesture.straightLine; }
  tool = next; canvas.dataset.tool = tool;
  const erasing = tool === "eraser" || tool === "point-eraser";
  el("tool-cursor").toggleAttribute("hidden", !erasing);
  el("drawing-options").hidden = !currentBoard || !["stroke", "eraser", "point-eraser", "arrow"].includes(tool);
  el<HTMLInputElement>("ink-color").closest("label")!.hidden = erasing;
  el("width-controls").hidden = erasing;
  el("eraser-controls").hidden = !erasing;
  el("ink-presets").hidden = erasing;
  el("toggle-eraser").textContent = erasing ? "Zum Stift (P)" : "Radierer (E)";
  el("toggle-eraser").setAttribute("aria-pressed", String(erasing));
  el("drawing-description").textContent = tool === "point-eraser" ? "Nur berührte Strichteile radieren." : tool === "eraser" ? "Ganze Striche radieren." : tool === "arrow" ? "Pfeile ohne Einrasten zeichnen." : "Linie zeichnen und Stift am Ende kurz halten: gerade ziehen. Strichstärken bei 100 % in Pixeln.";
  for (const button of document.querySelectorAll<HTMLButtonElement>("button[data-tool]")) {
    const active = button.dataset.tool === tool; button.classList.toggle("active", active); button.setAttribute("aria-pressed", String(active));
  }
  positionToolbar();
  updateInspector(); render();
}
function requireUnlocked(ids: string[]) {
  if (ids.some((id) => elements.get(id)?.locked)) throw new Error("Die Aktion enthält gesperrte Objekte. Bitte zuerst entsperren.");
}
async function lockSelection(locked: boolean) {
  if (busy || !selected.size || !discardDraft()) return;
  const changes = [...expandGroups(selected)].map((id) => elements.get(id)).filter((element) => element !== undefined)
    .filter((element) => Boolean(element.locked) !== locked);
  await saveElements(changes.map((element) => ({ ...element, locked })));
}
async function reorderSelection(front: boolean) {
  if (busy || !selected.size || !discardDraft()) return;
  const ids = expandGroups(selected); requireUnlocked([...ids]);
  const values = [...elements.values()].map((element) => element.zIndex ?? 0);
  let index = front ? Math.max(0, ...values) : Math.min(0, ...values) - ids.size - 1;
  const changes = ordered(elements).filter((element) => ids.has(element.id)).map((element) => ({ ...element, zIndex: ++index }));
  await saveElements(changes);
}
el("lock-selection").addEventListener("click", () => run(() => lockSelection(true)));
el("unlock-selection").addEventListener("click", () => run(() => lockSelection(false)));
el("bring-front").addEventListener("click", () => run(() => reorderSelection(true)));
el("send-back").addEventListener("click", () => run(() => reorderSelection(false)));
async function insertTemplate(name: string) {
  if (!currentBoard || busy || !discardDraft()) return;
  const { w, h } = size(), center = { x: view.x + w / view.zoom / 2, y: view.y + h / view.zoom / 2 };
  const templates: Record<string, { title: string; prompts: string[] }[]> = {
    brainstorm: [
      { title: "Ideen", prompts: ["Welche Idee wollen wir verfolgen?", "Was wäre, wenn …?"] },
      { title: "Offene Fragen", prompts: ["Was wissen wir noch nicht?", "Welche Annahme prüfen wir?"] },
      { title: "Nächste Schritte", prompts: ["Was machen wir als Nächstes?", "Wer übernimmt bis wann?"] }
    ],
    retro: [
      { title: "Gut gelaufen", prompts: ["Das behalten wir bei.", "Darauf sind wir stolz."] },
      { title: "Verbessern", prompts: ["Das hat uns gebremst.", "Das wollen wir ändern."] },
      { title: "Ausprobieren", prompts: ["Unser nächstes Experiment.", "So messen wir den Erfolg."] }
    ],
    kanban: [
      { title: "Zu erledigen", prompts: ["Aufgabe\nVerantwortlich:\nTermin:"] },
      { title: "In Arbeit", prompts: ["Aufgabe\nNächster Schritt:"] },
      { title: "Erledigt", prompts: ["Ergebnis\nAbgenommen am:"] }
    ]
  };
  const columns = templates[name];
  if (!columns) throw new Error("Unbekannte Vorlage.");
  const created: BoardElement[] = [];
  for (const [column, entry] of columns.entries()) {
    const x = center.x - 510 + column * 350, y = center.y - 270, color = COLORS[column * 2]!;
    const frame = { ...newElement("frame", { x, y }), w: 320, h: 540, text: entry.title, color };
    created.push(frame);
    for (const [row, text] of entry.prompts.entries()) {
      created.push({ ...newElement("sticky", { x: x + 24, y: y + 32 + row * 230 }), w: 270, h: 200, text, color });
    }
  }
  await saveElements(created); choose(new Set(created.map((element) => element.id))); setTool("select"); fitElements(created);
}
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-template]")) {
  button.addEventListener("click", () => run(() => insertTemplate(button.dataset.template!)));
}
const inkPresets = [
  { color: "#263a34", name: "Dunkel" }, { color: "#e05252", name: "Rot" },
  { color: "#3d73d9", name: "Blau" }, { color: "#23874b", name: "Grün" }, { color: "#edaa15", name: "Gelb" }
];
function updateInkPresets() {
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-ink]")) {
    const active = button.dataset.ink === inkColor();
    button.classList.toggle("active", active); button.setAttribute("aria-pressed", String(active));
  }
}
for (const preset of inkPresets) {
  const button = document.createElement("button"); button.className = "ink-preset"; button.dataset.ink = preset.color;
  button.style.backgroundColor = preset.color; button.title = preset.name; button.setAttribute("aria-label", `Stiftfarbe ${preset.name}`);
  button.addEventListener("click", () => { el<HTMLInputElement>("ink-color").value = preset.color; updateInkPresets(); });
  el("ink-presets").append(button);
}
el("ink-color").addEventListener("input", updateInkPresets); updateInkPresets();
el("toggle-eraser").addEventListener("click", () => setTool(tool === "eraser" || tool === "point-eraser" ? "stroke" : "point-eraser"));
function updateWidths(width: number) {
  el<HTMLSelectElement>("ink-width").value = String(width);
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-width]")) button.setAttribute("aria-pressed", String(Number(button.dataset.width) === width));
  el("custom-width-value").textContent = `${width} px`;
}
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-width]")) button.addEventListener("click", () => updateWidths(Number(button.dataset.width)));
el("custom-width").addEventListener("input", () => {
  const width = Number(el<HTMLInputElement>("custom-width").value), select = el<HTMLSelectElement>("ink-width");
  const custom = select.querySelector<HTMLOptionElement>('[data-custom]')!;
  custom.value = String(width); updateWidths(width);
});
async function mutate(action: () => Promise<void>) {
  if (busy) throw new Error("Eine Änderung wird noch gespeichert. Bitte kurz warten.");
  busy++; el("saving").textContent = "Wird gespeichert …"; el("saving").classList.remove("error"); updateInspector();
  try { await action(); el("saving").textContent = "Auf eurem Server gespeichert"; }
  catch (error) {
    el("saving").textContent = "Nicht gespeichert – siehe Fehlermeldung"; el("saving").classList.add("error");
    if (user && currentBoard) { try { await refreshBoard(); } catch (refreshError) { report(refreshError); } }
    throw error;
  } finally { busy--; render(); updateInspector(); updateInkStatus(); run(flushInk); }
}
function sameContent(a: BoardElement | null, b: BoardElement | null) {
  if (!a || !b) return a === b;
  return JSON.stringify(parseElement({ ...a, version: 0 })) === JSON.stringify(parseElement({ ...b, version: 0 }));
}
function recordHistory(updates: ElementUpdate[]) {
  const before = new Map<string, BoardElement | null>(), after = new Map<string, BoardElement | null>();
  for (const update of updates) {
    if (sameContent(update.previous ?? null, update.element)) continue;
    before.set(update.id, update.previous ?? null); after.set(update.id, update.element);
  }
  if (!before.size) return;
  const bytes = JSON.stringify([...before]).length * 2 + JSON.stringify([...after]).length * 2;
  undoStack.push({ before, after, bytes }); redoStack = [];
  while (undoStack.length > 100 || undoStack.reduce((sum, entry) => sum + entry.bytes, 0) > historyLimit) undoStack.shift();
  if (!undoStack.length) notify("Diese große Aktion überschreitet das Verlaufslimit von 16 MiB und kann nicht rückgängig gemacht werden.");
}
async function commit(changes: ElementChange[], record: boolean | "strokes" = true) {
  if (presentation) throw new Error("Im Präsentationsmodus sind keine Änderungen möglich.");
  if (pendingInk.size && record !== "strokes") throw new Error("Bitte zuerst die ausstehenden Striche speichern.");
  if (!currentBoard || !changes.length) return;
  const boardId = currentBoard.id;
  await mutate(async () => {
    const result = await api<{ updates: ElementUpdate[] }>(`/boards/${boardId}/changes`, "POST", { changes });
    if (currentBoard?.id !== boardId) return;
    acceptChange({ type: "batch", boardId, updates: result.updates });
    if (record === "strokes") for (const update of result.updates) recordHistory([update]);
    else if (record) recordHistory(result.updates);
  });
}
function updateInkStatus() {
  el("ink-recovery").hidden = !pendingInk.size;
  el("ink-retry").hidden = !inkFailure;
  el<HTMLButtonElement>("ink-retry").disabled = inkFlushing;
  if (!pendingInk.size) return;
  el("saving").classList.toggle("error", Boolean(inkFailure));
  el("saving").textContent = inkFailure ? `${pendingInk.size} Strich(e) NICHT gespeichert – erneut versuchen oder sichern.` :
    `${pendingInk.size} Strich(e) warten auf Speicherung – Weiterschreiben möglich.`;
}
function queueInk(stroke: BoardElement) {
  pendingInk.set(stroke.id, stroke);
  render(); updateInspector(); updateInkStatus();
  run(flushInk);
}
async function flushInk() {
  if (busy || inkFlushing || inkFailure || !pendingInk.size || !currentBoard) return;
  inkFlushing = true;
  try {
    while (pendingInk.size) {
      for (const [id, stroke] of pendingInk) {
        const saved = elements.get(id);
        if (saved && sameContent(saved, stroke)) {
          recordHistory([{ id, version: saved.version, element: saved, previous: null }]);
          pendingInk.delete(id);
        }
      }
      if (!pendingInk.size) break;
      const batch: BoardElement[] = [];
      let bytes = 0;
      for (const stroke of pendingInk.values()) {
        const length = new Blob([JSON.stringify(stroke)]).size;
        if (batch.length && bytes + length > 1024 * 1024) break;
        batch.push(stroke); bytes += length;
      }
      await commit(batch.map((element) => ({ id: element.id, expectedVersion: 0, element })), "strokes");
      for (const stroke of batch) pendingInk.delete(stroke.id);
    }
    el("saving").textContent = "Auf eurem Server gespeichert"; el("saving").classList.remove("error");
  } catch (error) {
    inkFailure = error instanceof Error ? error : new Error("Striche konnten nicht gespeichert werden.");
    throw inkFailure;
  } finally {
    inkFlushing = false; updateInkStatus(); render(); updateInspector();
  }
}
el("ink-retry").addEventListener("click", () => run(async () => {
  if (inkFlushing || !pendingInk.size) return;
  try {
    await refreshBoard();
    inkFailure = null;
    await flushInk();
  } catch (error) {
    inkFailure = error instanceof Error ? error : new Error("Speicherung fehlgeschlagen.");
    updateInkStatus(); throw inkFailure;
  }
}));
el("ink-backup").addEventListener("click", () => {
  if (!currentBoard || !pendingInk.size) return;
  const batches: BoardElement[][] = [[]];
  let bytes = 0;
  for (const stroke of pendingInk.values()) {
    const length = new Blob([JSON.stringify(stroke)]).size;
    if (bytes + length > MAX_IMPORT_BYTES - 4096) { batches.push([]); bytes = 0; }
    batches.at(-1)!.push(stroke); bytes += length + 1;
  }
  for (const [index, strokes] of batches.entries()) {
    const document = { format: "uniboard", version: 2, name: "Ungespeicherte Striche", elements: strokes, comments: [] };
    downloadBlob(new Blob([JSON.stringify(document)], { type: "application/json" }), `${safeName(currentBoard.name)}-ungespeichert-${index + 1}.uniboard.json`);
  }
});
async function saveElements(upserts: BoardElement[], deletions: BoardElement[] = []) {
  await commit([...upserts.map((element) => ({ id: element.id, expectedVersion: element.version, element })),
    ...deletions.map((element) => ({ id: element.id, expectedVersion: element.version, element: null }))]);
}
async function historyAction(redo: boolean) {
  if (pendingInk.size) throw new Error("Bitte zuerst die ausstehenden Striche speichern.");
  if (busy || gesture || !currentBoard) return;
  if (inspectorDirty) throw new Error("Bitte den Textentwurf zuerst übernehmen oder die Auswahl aufheben.");
  const stack = redo ? redoStack : undoStack, entry = stack.at(-1); if (!entry) return;
  const expected = redo ? entry.before : entry.after, target = redo ? entry.after : entry.before;
  for (const [id, value] of expected) if (!sameContent(elements.get(id) ?? null, value)) {
    throw new Error("Diese Aktion kann nicht zurückgenommen/wiederholt werden: Beteiligte Objekte wurden inzwischen verändert. Fremde Änderungen bleiben erhalten.");
  }
  const changes = [...target].map(([id, value]) => {
    const expectedVersion = revisions.get(id) ?? 0;
    return { id, expectedVersion, element: value ? { ...value, version: expectedVersion } : null };
  });
  await commit(changes, false); stack.pop(); (redo ? undoStack : redoStack).push(entry); updateInspector();
}
async function deleteSelected() {
  if (busy || !currentBoard || !selected.size || !discardDraft()) return;
  const ids = new Set(selected);
  for (const element of elements.values()) if (element.parentId && ids.has(element.parentId)) ids.add(element.id);
  requireUnlocked([...ids]);
  await saveElements([], [...ids].map((id) => elements.get(id)).filter((element) => element !== undefined));
}
function copySelection() {
  if (!selected.size) throw new Error("Bitte zuerst Objekte auswählen.");
  clipboard = [...moveIds(selected)].map((id) => elements.get(id)).filter((element) => element !== undefined).map((element) => resolveArrow(element, elements));
  pasteOffset = 0; updateInspector(); notify(`${clipboard.length} Objekt(e) intern kopiert.`, true);
}
async function pasteSelection() {
  if (!currentBoard || busy || !clipboard.length) return;
  if (!discardDraft()) return;
  inspectorDirty = false; el<HTMLTextAreaElement>("comment-text").value = "";
  pasteOffset += 24;
  const ids = new Map(clipboard.map((element) => [element.id, makeId()])), groups = new Map<string, string>();
  const copies = orderedElements(clipboard).map((element) => {
    const copy = { ...element, id: ids.get(element.id)!, x: element.x + pasteOffset, y: element.y + pasteOffset, version: 0, zIndex: ++nextLayer };
    delete copy.locked;
    if (element.groupId) {
      copy.groupPath = groupPath(element).map((id) => { if (!groups.has(id)) groups.set(id, makeId()); return groups.get(id)!; });
      copy.groupId = copy.groupPath[0]!;
    }
    if (element.parentId) { const parent = ids.get(element.parentId); if (parent) copy.parentId = parent; else delete copy.parentId; }
    for (const field of ["startBinding", "endBinding"] as const) {
      const binding = element[field], target = binding && ids.get(binding.elementId);
      if (binding && target) copy[field] = { ...binding, elementId: target }; else delete copy[field];
    }
    return copy;
  });
  await saveElements(copies); inspectorDirty = false; choose(new Set(copies.map((element) => element.id)));
}
async function groupSelection(ungroup: boolean) {
  if (busy || selected.size < (ungroup ? 1 : 2)) return;
  const groupId = makeId(), ids = expandGroups(selected);
  requireUnlocked([...ids]);
  if ([...ids].some((id) => elements.get(id)?.kind === "presentation")) throw new Error("Präsentationsrahmen bleiben unabhängig und können nicht gruppiert werden.");
  const changes = [...ids].map((id) => {
    return regroup(elements.get(id)!, ungroup ? null : groupId);
  });
  await saveElements(changes); choose(new Set(ids));
}
async function layoutSelection(action: string) {
  if (busy || selected.size < 2) return;
  const units = new Map<string, BoardElement[]>();
  const selectedFrames = [...selected].map((id) => elements.get(id)).filter((element) => element?.kind === "frame");
  for (const id of selected) {
    const element = elements.get(id); if (!element) continue;
    if (selectedFrames.some((frame) => frame && movesWith(frame, resolveArrow(element, elements), elements))) continue;
    const key = element.groupId ?? element.id; units.set(key, [...(units.get(key) ?? []), resolveArrow(element, elements)]);
  }
  const entries = [...units.values()].map((members) => ({ members, box: unionBounds(members) }));
  if (entries.length < (action.startsWith("distribute") ? 3 : 2)) throw new Error("Zum Ausrichten sind zwei, zum Verteilen drei unabhängige Objekte/Gruppen nötig.");
  const owned = new Set<string>();
  for (const entry of entries) for (const id of moveIds(new Set(entry.members.map((element) => element.id)))) {
    if (owned.has(id)) throw new Error("Die Auswahl enthält überlappende Rahmen/Gruppen. Bitte diese Einheiten getrennt ausrichten.");
    owned.add(id);
  }
  requireUnlocked([...owned]);
  const all = unionBounds(entries.flatMap((entry) => entry.members)), moved = new Map<string, BoardElement>();
  if (action === "distribute-x") entries.sort((a, b) => a.box.x - b.box.x);
  if (action === "distribute-y") entries.sort((a, b) => a.box.y - b.box.y);
  const horizontal = action === "distribute-x";
  const gap = action.startsWith("distribute") ? ((horizontal ? all.w : all.h) - entries.reduce((sum, entry) => sum + (horizontal ? entry.box.w : entry.box.h), 0)) / (entries.length - 1) : 0;
  let cursor = horizontal ? all.x : all.y;
  for (const entry of entries) {
    const b = entry.box;
    const dx = action === "left" ? all.x - b.x : action === "right" ? all.x + all.w - b.x - b.w : action === "center-x" ? all.x + all.w / 2 - b.x - b.w / 2 : action === "distribute-x" ? cursor - b.x : 0;
    const dy = action === "top" ? all.y - b.y : action === "bottom" ? all.y + all.h - b.y - b.h : action === "center-y" ? all.y + all.h / 2 - b.y - b.h / 2 : action === "distribute-y" ? cursor - b.y : 0;
    for (const id of moveIds(new Set(entry.members.map((element) => element.id)))) {
      const original = elements.get(id)!; moved.set(id, { ...original, x: original.x + dx, y: original.y + dy });
    }
    cursor += (horizontal ? b.w : b.h) + gap;
  }
  await saveElements([...moved.values()]);
}
function newElement(kind: Kind, point: Point): BoardElement {
  return { id: makeId(), kind, x: kind === "arrow" ? point.x : snap(point.x), y: kind === "arrow" ? point.y : snap(point.y), w: kind === "text" ? 280 : kind === "presentation" ? 640 : 200,
    h: kind === "text" ? 100 : kind === "presentation" ? 360 : 170, text: kind === "sticky" ? "" : kind === "text" ? "Dein Text" : kind === "frame" ? "Neuer Rahmen" : "",
    color: kind === "text" ? "#ffffff" : kind === "arrow" || kind === "stroke" ? inkColor() : fillColor, version: 0, zIndex: ++nextLayer,
    ...(kind === "presentation" ? { slideNumber: Math.max(0, ...presentationFrames().map((frame) => frame.slideNumber ?? 1)) + 1 } : {}),
    ...(kind === "arrow" || kind === "stroke" ? { strokeWidth: inkWidth() } : {}) };
}
function targetAt(point: Point, padding = 12 / view.zoom) {
  return ordered(elements).reverse().find((element) => {
    if (["arrow", "stroke", "presentation"].includes(element.kind)) return false;
    const b = bounds(element);
    return point.x >= b.x - padding && point.x <= b.x + b.w + padding &&
      point.y >= b.y - padding && point.y <= b.y + b.h + padding;
  });
}
function eraseAt(point: Point, active: Gesture) {
  const candidates = new Map(elements);
  for (const id of active.erased.keys()) candidates.delete(id);
  for (const [id, preview] of active.previews) candidates.set(id, preview);
  for (const element of candidates.values()) {
    if (element.locked || !strokeHit(element, point, eraserRadius())) continue;
    if (elements.has(element.id)) active.erased.set(element.id, element);
    active.previews.delete(element.id);
    if (tool === "point-eraser") {
      for (const points of eraseStroke(element, point, eraserRadius())) {
        const fragment = normalizeStroke({ ...element, id: makeId(), version: 0 }, points);
        active.previews.set(fragment.id, fragment);
      }
    }
  }
}
function contact(event: PointerEvent): Contact {
  const rect = canvas.getBoundingClientRect();
  return { id: event.pointerId, type: event.pointerType, x: event.clientX - rect.left, y: event.clientY - rect.top,
    width: event.width, height: event.height };
}
function releasePointer(id: number) {
  if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
}
function clearPointers() {
  const ids = [...input.touches.keys()];
  if (gesture) ids.push(gesture.pointerId);
  input.clear(); navigation = null;
  cancelGesture();
  for (const id of ids) releasePointer(id);
}
function rebaseNavigation() {
  const entries = [...input.touches].slice(0, 2);
  navigation = entries.length === 2 ? {
    ids: entries.map(([id]) => id), points: entries.map(([, point]) => point), view: { ...view }
  } : null;
}
canvas.addEventListener("pointerdown", (event) => {
  if (!currentBoard || event.button > 2) return;
  if (!input.begin(contact(event))) { event.preventDefault(); return; }
  canvas.setPointerCapture(event.pointerId);
  if (event.pointerType === "pen" && gesture && gesture.pointerId !== event.pointerId) cancelGesture();
  if (event.pointerType === "touch") {
    if (input.navigating) {
      cancelGesture(false); rebaseNavigation(); event.preventDefault(); return;
    }
    if (input.penUsed) { event.preventDefault(); return; }
  }
  if (gesture || ((busy || pendingInk.size) && tool !== "stroke" && !presentation)) return;
  if (tool === "stroke" && !presentation && new Set([...elements.keys(), ...pendingInk.keys()]).size >= MAX_ELEMENTS) {
    notify("Das Board hat bereits 2000 Objekte. Bitte ein neues Board anlegen."); return;
  }
  if (inlineEdit) { event.preventDefault(); run(finishInlineEdit); return; }
  const point = screenPoint(event);
  const active: Gesture = { mode: "pan", pointerId: event.pointerId, start: point, screen: { x: event.clientX, y: event.clientY },
    view: { x: view.x, y: view.y }, boardId: currentBoard.id, originals: new Map(), previews: new Map(), points: [],
    erased: new Map(), baseSelection: new Set(selected), end: point, targetId: null };
  if (presentation || space || event.button === 1 || event.button === 2) active.mode = "pan";
  else if (tool === "select" || tool === "lasso") {
    const target = event.target instanceof Element ? event.target : null;
    const resizeId = target?.closest("[data-resize]")?.getAttribute("data-resize");
    const id = resizeId === "selection" ? [...selected][0] : resizeId ?? target?.closest("[data-id]")?.getAttribute("data-id");
    if (!id || event.altKey || (tool === "lasso" && !resizeId)) {
      if (!discardDraft()) return;
      inspectorDirty = false; active.mode = tool === "lasso" ? "lasso" : "marquee"; active.points = [point]; active.baseSelection = event.shiftKey ? new Set(selected) : new Set();
      choose(new Set(active.baseSelection));
    } else {
      const group = expandGroups(new Set([id]));
      if (event.shiftKey && !resizeId) {
        const next = new Set(selected), remove = [...group].every((member) => next.has(member));
        for (const member of group) if (remove) next.delete(member); else next.add(member);
        choose(next); event.preventDefault(); return;
      }
      if (!selected.has(id) && !choose(group)) return;
      active.mode = resizeId ? "resize" : "move";
      active.targetId = id;
      const ids = resizeId && selected.size === 1 && elements.get(id)?.kind === "frame" ? new Set([id]) : moveIds(selected);
      if ([...ids].some((member) => elements.get(member)?.locked)) {
        notify("Die Auswahl enthält gesperrte Objekte. Zum Bearbeiten zuerst entsperren.");
        event.preventDefault(); return;
      }
      for (const member of ids) {
        const original = elements.get(member); if (!original) continue;
        const shown = resolveArrow(original, elements); active.originals.set(member, original);
        const preview = { ...shown };
        if (preview.kind === "arrow" && ids.size === 1 && active.mode === "move") { delete preview.startBinding; delete preview.endBinding; }
        if (preview.kind === "arrow" && active.mode === "resize") delete preview.endBinding;
        active.previews.set(member, preview);
      }
    }
  } else if (tool === "eraser" || tool === "point-eraser") {
    if (!discardDraft()) return;
    inspectorDirty = false; active.mode = "erase"; eraseAt(point, active);
  } else if (tool === "sticky" || tool === "text") {
    if (!discardDraft()) return;
    el<HTMLTextAreaElement>("comment-text").value = "";
    inspectorDirty = false; active.mode = "create";
    const element = newElement(tool, point); active.previews.set(element.id, element);
  } else {
    if (!discardDraft()) return;
    inspectorDirty = false;
    const element = newElement(tool, point);
    active.mode = "draw"; selected = tool === "stroke" ? new Set() : new Set([element.id]);
    if (tool === "stroke") { active.points = [point]; active.previews.set(element.id, normalizeStroke(element, active.points)); }
    else {
      element.w = tool === "arrow" ? 80 : tool === "frame" ? 500 : tool === "presentation" ? 640 : 160;
      element.h = tool === "arrow" ? 50 : tool === "frame" ? 350 : tool === "presentation" ? 360 : 100;
      active.previews.set(element.id, element);
    }
  }
  gesture = active; canvas.setPointerCapture(event.pointerId); event.preventDefault(); render();
  if (active.mode === "draw" || active.mode === "erase" || active.mode === "marquee" || active.mode === "lasso") el<HTMLTextAreaElement>("comment-text").value = "";
  updateInspector();
});
canvas.addEventListener("pointermove", (event) => {
  if (!input.move(contact(event))) {
    if (gesture?.pointerId === event.pointerId) cancelGesture();
    if (navigation?.ids.includes(event.pointerId)) rebaseNavigation();
    return;
  }
  if (event.pointerType === "touch" && input.navigating) {
    if (navigation) {
      const first = input.touches.get(navigation.ids[0]!), second = input.touches.get(navigation.ids[1]!);
      if (first && second) {
        Object.assign(view, transformView(navigation.view, navigation.points[0]!, navigation.points[1]!, first, second));
        scheduleRender();
      }
    }
    event.preventDefault(); return;
  }
  const point = screenPoint(event); lastPresencePoint = point;
  const cursor = el<SVGCircleElement>("tool-cursor");
  cursor.setAttribute("cx", String(point.x)); cursor.setAttribute("cy", String(point.y)); cursor.setAttribute("r", String(eraserRadius()));
  cursor.toggleAttribute("hidden", tool !== "point-eraser" && tool !== "eraser");
  if (Date.now() - lastPresenceSent > 160) run(sendPresence);
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  const active = gesture, dx = point.x - active.start.x, dy = point.y - active.start.y;
  if (active.mode === "pan") {
    view.x = active.view.x - (event.clientX - active.screen.x) / view.zoom; view.y = active.view.y - (event.clientY - active.screen.y) / view.zoom;
  } else if (active.mode === "move") {
    const first = [...active.originals.values()][0];
    if (first) {
      const deltaX = snap(first.x + dx) - first.x, deltaY = snap(first.y + dy) - first.y;
      for (const [id, original] of active.originals) {
        const preview = active.previews.get(id)!;
        preview.x = original.x + deltaX; preview.y = original.y + deltaY;
      }
    }
  } else if (active.mode === "resize") {
    const original = [...active.originals.values()][0], preview = [...active.previews.values()][0];
    if (active.originals.size > 1) {
      const box = unionBounds([...active.originals.values()].map((element) => resolveArrow(element, elements)));
      const minimum = Math.max(.01, ...[...active.originals.values()].map((element) =>
        element.kind === "stroke" || element.kind === "arrow" ? .01 : Math.max(20 / element.w, 20 / element.h)));
      const scale = Math.max(minimum, Math.max((box.w + dx) / Math.max(1, box.w), (box.h + dy) / Math.max(1, box.h)));
      for (const [id, element] of active.originals) {
        const shown = resolveArrow(element, elements), next = active.previews.get(id)!;
        next.x = box.x + (shown.x - box.x) * scale; next.y = box.y + (shown.y - box.y) * scale;
        next.w = shown.w * scale; next.h = shown.h * scale;
        if (element.strokeWidth !== undefined) next.strokeWidth = Math.max(1, Math.min(40, element.strokeWidth * scale));
        if (element.fontSize !== undefined) next.fontSize = Math.max(6, Math.min(200, element.fontSize * scale));
        if (element.textStyles) next.textStyles = element.textStyles.map((style) => style.fontSize === undefined ? style : { ...style, fontSize: Math.max(6, Math.min(200, style.fontSize * scale)) });
        delete next.startBinding; delete next.endBinding;
      }
    } else if (original && preview) {
      const shown = resolveArrow(original, elements);
      preview.w = original.kind === "arrow" ? shown.w + dx : Math.max(original.kind === "stroke" ? 1 : 40, snap(original.w + dx));
      preview.h = original.kind === "arrow" ? shown.h + dy : Math.max(original.kind === "stroke" ? 1 : 40, snap(original.h + dy));
      if (original.kind === "image" || original.kind === "presentation") preview.h = preview.w * original.h / original.w;
      if (original.kind === "arrow") delete preview.endBinding;
    }
  } else if (active.mode === "lasso") {
    if (distance(active.points.at(-1)!, point) > 2 / view.zoom) {
      if (active.points.length >= MAX_POINTS) active.points = active.points.filter((_, index) => index % 2 === 0);
      active.points.push(point);
    }
    const ids = new Set(active.baseSelection);
    for (const element of elements.values()) if (polygonContains(resolveArrow(element, elements), active.points)) ids.add(element.id);
    selected = expandGroups(ids); active.end = point; updateInspector();
  } else if (active.mode === "marquee") {
    const box: BoardElement = { id: "marquee", kind: "rectangle", x: Math.min(active.start.x, point.x), y: Math.min(active.start.y, point.y),
      w: Math.abs(dx), h: Math.abs(dy), text: "", color: "#ffffff", version: 0 };
    const ids = new Set(active.baseSelection);
    for (const element of elements.values()) if (contains(box, resolveArrow(element, elements))) ids.add(element.id);
    selected = expandGroups(ids); active.end = point; updateInspector();
  } else if (active.mode === "erase") {
    const steps = Math.max(1, Math.min(1000, Math.ceil(distance(active.end, point) / Math.max(1, eraserRadius() / 2))));
    for (let index = 1; index <= steps; index++) eraseAt({ x: active.end.x + (point.x - active.end.x) * index / steps, y: active.end.y + (point.y - active.end.y) * index / steps }, active);
    active.end = point;
  } else if (active.mode === "draw") {
    const preview = [...active.previews.values()][0];
    if (preview?.kind === "stroke") {
      const events = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [];
      for (const sample of events.length ? events : [event]) {
        const next = screenPoint(sample);
        if (distance(active.points.at(-1)!, next) < .7 / view.zoom) continue;
        if (active.points.length >= MAX_POINTS) active.points = active.points.filter((_, index) => index % 2 === 0);
        active.points.push(next);
        if (event.pointerType === "pen" && tool === "stroke") updateLineHold(active, next);
      }
      if (event.pointerType === "pen" && tool === "stroke") updateLineHold(active, point);
      scheduleInkPreview(); return;
    } else if (preview) {
      const arrow = preview.kind === "arrow", end = { x: arrow ? point.x : snap(point.x), y: arrow ? point.y : snap(point.y) };
      preview.x = arrow ? active.start.x : Math.min(end.x, snap(active.start.x));
      preview.y = arrow ? active.start.y : Math.min(end.y, snap(active.start.y));
      preview.w = arrow ? end.x - preview.x : Math.max(40, Math.abs(end.x - snap(active.start.x)));
      preview.h = arrow ? end.y - preview.y : Math.max(40, Math.abs(end.y - snap(active.start.y)));
      if (preview.kind === "presentation") {
        preview.w = Math.max(40, Math.abs(dx), Math.abs(dy) * 16 / 9); preview.h = preview.w * 9 / 16;
        preview.x = dx < 0 ? active.start.x - preview.w : active.start.x;
        preview.y = dy < 0 ? active.start.y - preview.h : active.start.y;
      }
    }
  }
  scheduleRender();
});
canvas.addEventListener("pointerup", (event) => {
  const navigating = event.pointerType === "touch" && input.navigating;
  input.end(event.pointerId);
  if (navigating) { rebaseNavigation(); releasePointer(event.pointerId); return; }
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  const completed = gesture; clearLineHold(completed); gesture = null;
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  const stroke = completed.mode === "draw" ? [...completed.previews.values()][0] : undefined;
  if (stroke?.kind === "stroke") {
    const last = screenPoint(event);
    if (completed.straightLine && distance(completed.straightLine[1], last) * view.zoom > LINE_HOLD_RADIUS) delete completed.straightLine;
    if (distance(completed.points.at(-1)!, last) > .1 && completed.points.length < MAX_POINTS) completed.points.push(last);
    const points = completed.straightLine ?? completed.points;
    const ink = normalizeStroke(stroke, points);
    const note = ordered(elements).reverse().find((element) => isNoteLike(element) && !element.locked &&
      points.every((point) => shapeContainsPoint(element, point)));
    if (note) ink.parentId = note.id;
    queueInk(ink); return;
  }
  render(); updateInspector();
  if ((completed.mode === "move" || completed.mode === "resize") && distance(completed.start, screenPoint(event)) < 1 / view.zoom) {
    const id = completed.mode === "move" ? completed.targetId : null;
    const point = { x: event.clientX, y: event.clientY };
    if (id && event.button === 0) {
      // Replaced SVG nodes and pointer capture suppress native double-clicks in some browsers.
      const doubleTap = lastObjectTap?.id === id && event.timeStamp - lastObjectTap.time < 450 && distance(lastObjectTap.point, point) < 6;
      lastObjectTap = doubleTap ? null : { id, time: event.timeStamp, point };
      if (doubleTap || (isNoteLike(elements.get(id)) && selected.size === 1)) beginInlineEdit(id);
    } else lastObjectTap = null;
    return;
  }
  lastObjectTap = null;
  if (completed.mode === "erase") { run(() => saveElements([...completed.previews.values()], [...completed.erased.values()])); return; }
  if (completed.mode === "marquee" || completed.mode === "lasso" || completed.mode === "pan") return;
  if (completed.mode === "create") {
    const element = [...completed.previews.values()][0]!;
    selected = new Set([element.id]); setTool("select");
    run(async () => { await saveElements([element]); updateInspector(); beginInlineEdit(element.id); }); return;
  }
  const changes = [...completed.previews.values()].filter((element) => !sameContent(completed.originals.get(element.id) ?? null, element));
  if (!changes.length) return;
  if (completed.mode === "move") {
    const orderedChanges = orderedElements(changes);
    for (const element of orderedChanges) element.zIndex = ++nextLayer;
    for (const element of changes) if (element.parentId) {
      const parent = completed.previews.get(element.parentId) ?? elements.get(element.parentId);
      if (!parent || !(element.points ?? []).every((point) => shapeContainsPoint(parent, { x: element.x + point.x * element.w, y: element.y + point.y * element.h }))) delete element.parentId;
    }
  }
  if (completed.mode === "draw" && changes[0]?.kind !== "stroke") setTool("select");
  run(async () => {
    await saveElements(changes);
    if (completed.mode === "draw" && isNoteLike(changes[0])) beginInlineEdit(changes[0]!.id);
  });
});
function cancelGesture(release = true) {
  lastObjectTap = null;
  const active = gesture; gesture = null;
  if (active) clearLineHold(active);
  if (release && active) releasePointer(active.pointerId);
  if (active?.mode === "marquee" || active?.mode === "lasso") selected = active.baseSelection;
  render(); updateInspector();
}
function endCancelledPointer(event: PointerEvent) {
  input.end(event.pointerId);
  if (gesture?.pointerId === event.pointerId) cancelGesture();
  if (navigation?.ids.includes(event.pointerId)) rebaseNavigation();
  releasePointer(event.pointerId);
}
canvas.addEventListener("pointercancel", endCancelledPointer);
canvas.addEventListener("lostpointercapture", endCancelledPointer);
canvas.addEventListener("dblclick", (event) => {
  if (presentation || input.navigating || tool !== "select" || event.button !== 0 || inlineEdit) return;
  // Pointer gestures redraw SVG nodes, so the double-click may target the canvas itself.
  const id = (event.target instanceof Element ? event.target.closest("[data-id]")?.getAttribute("data-id") : null) ??
    targetAt(screenPoint(event), 0)?.id;
  if (id && choose(new Set([id]))) beginInlineEdit(id);
});
canvas.addEventListener("contextmenu", (event) => event.preventDefault());
for (const name of ["touchstart", "touchmove", "gesturestart", "gesturechange"]) {
  canvas.addEventListener(name, (event) => { if (currentBoard) event.preventDefault(); }, { passive: false });
}
canvas.addEventListener("wheel", (event) => { event.preventDefault(); zoom(Math.exp(-event.deltaY * .0015), screenPoint(event)); }, { passive: false });
canvas.addEventListener("pointerleave", () => { if (!gesture) lastPresencePoint = null; el("tool-cursor").setAttribute("visibility", "hidden"); });
canvas.addEventListener("pointerenter", () => el("tool-cursor").removeAttribute("visibility"));
async function sendPresence() {
  if (!currentBoard || !user || !lastPresencePoint || presencePending || document.hidden) return;
  const boardId = currentBoard.id, point = lastPresencePoint; lastPresenceSent = Date.now(); presencePending = true;
  try {
    await api(`/boards/${boardId}/presence`, "POST", { clientId, ...point }); presenceErrorShown = false;
  } catch (error) {
    if (!presenceErrorShown) { presenceErrorShown = true; report(error); }
  } finally { presencePending = false; }
}
setInterval(() => { if (document.hasFocus()) run(sendPresence); }, 4000);

textInput.addEventListener("input", () => { inspectorDirty = true; });
el("apply-text").addEventListener("click", () => run(async () => {
  const current = singleSelected(); if (!current || !currentBoard || busy) return;
  if (current.version !== inspectorVersion && !confirm(`Dieses Objekt wurde inzwischen geändert.\nAktueller Servertext:\n${current.text}\n\nDeinen Textentwurf stattdessen speichern?`)) return;
  await saveElements([editedText(current, textInput.value)]); inspectorDirty = false; updateInspector(true);
}));
for (const color of objectColors) {
  const button = document.createElement("button"); button.className = "color"; button.dataset.color = color;
  button.style.backgroundColor = color; button.setAttribute("aria-label", `Farbe ${color}`);
  button.addEventListener("click", () => run(async () => {
    if (busy) return;
    requireUnlocked([...selected]);
    const upserts = [...selected].map((id) => elements.get(id)).filter((element) => element !== undefined).filter((element) => element.kind !== "image").map((element) => ({ ...element, color }));
    await saveElements(upserts);
  })); el("colors").append(button);
}
el("comment-form").addEventListener("submit", (event) => {
  event.preventDefault(); run(async () => {
    const element = singleSelected(); if (!element || !currentBoard) return;
    const boardId = currentBoard.id, input = el<HTMLTextAreaElement>("comment-text"), text = input.value;
    const result = await api<{ comment: BoardComment }>(`/boards/${boardId}/comments`, "POST", { elementId: element.id, text });
    if (currentBoard?.id === boardId) { acceptChange({ type: "comment", boardId, comment: result.comment }); if (input.value === text) input.value = ""; renderComments(); }
  });
});
function updateTimer() {
  const remaining = timer.endsAt === null ? timer.remainingMs : Math.max(0, timer.endsAt - Date.now() - serverOffset);
  const seconds = Math.ceil(remaining / 1000), display = el<HTMLOutputElement>("timer-display");
  display.textContent = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  display.classList.toggle("finished", remaining === 0);
  el<HTMLButtonElement>("timer-start").disabled = !currentBoard || (timer.endsAt !== null && remaining > 0);
  el<HTMLButtonElement>("timer-pause").disabled = !currentBoard || timer.endsAt === null || remaining === 0;
  el<HTMLButtonElement>("timer-reset").disabled = !currentBoard;
}
setInterval(updateTimer, 250);
el("timer-minutes").addEventListener("input", () => { durationDirty = true; });
async function changeTimer(action: "start" | "pause" | "reset") {
  if (!currentBoard) return;
  const boardId = currentBoard.id, minutes = Number(el<HTMLInputElement>("timer-minutes").value);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120) throw new Error("Timerdauer: 1-120 ganze Minuten.");
  const send = async (value: string) => {
    const result = await api<{ timer: TimerState; serverNow: number }>(`/boards/${boardId}/timer`, "POST", { action: value, version: timer.version, durationSeconds: minutes * 60 });
    if (currentBoard?.id === boardId) { acceptChange({ type: "timer", boardId, ...result }); updateTimer(); }
  };
  try {
    if (action === "start" && durationDirty) await send("reset");
    await send(action); durationDirty = false;
  } catch (error) { await refreshBoard(); throw error; }
}
for (const action of ["start", "pause", "reset"] as const) el(`timer-${action}`).addEventListener("click", () => run(() => changeTimer(action)));

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
const safeName = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, "_");
el("export-button").addEventListener("click", () => run(async () => {
  if (pendingInk.size) throw new Error("Ausstehende Striche zuerst speichern oder über „Ungespeicherte Striche sichern“ herunterladen.");
  if (!currentBoard || busy) return;
  if (inspectorDirty) throw new Error("Bitte den Textentwurf vor dem Export übernehmen.");
  const result = await api<Snapshot>(`/boards/${currentBoard.id}`), ids = new Set(result.elements.map((element) => element.id));
  const content = { format: "uniboard", version: 2, name: result.board.name, elements: result.elements, comments: result.comments.filter((comment) => ids.has(comment.elementId)) };
  downloadBlob(new Blob([JSON.stringify(content, null, 2)], { type: "application/json" }), `${safeName(result.board.name)}.uniboard.json`);
}));
el("import-button").addEventListener("click", () => el<HTMLInputElement>("import-file").click());
el("import-file").addEventListener("change", () => run(async () => {
  const input = el<HTMLInputElement>("import-file"), file = input.files?.[0]; input.value = "";
  if (!file) return;
  if (pendingInk.size) throw new Error("Bitte vor dem Import die ausstehenden Striche speichern.");
  if (file.size > MAX_IMPORT_BYTES) throw new Error("Importdatei darf maximal 32 MiB groß sein.");
  let document: unknown; try { document = JSON.parse(await file.text()); } catch { throw new Error("Die Datei enthält kein gültiges JSON."); }
  parseImport(document);
  const result = await api<{ board: Board }>("/boards", "POST", { document });
  await loadBoards(false); await openBoard(result.board); notify("Import wurde als neues Board gespeichert.", true);
}));
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image(); image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Bild konnte nicht geladen werden.")); image.src = src;
  });
}
el("image-button").addEventListener("click", () => el<HTMLInputElement>("image-file").click());
el("image-file").addEventListener("change", () => run(async () => {
  const input = el<HTMLInputElement>("image-file"), file = input.files?.[0]; input.value = "";
  if (file) await insertImage(file);
}));
async function insertImage(file: File) {
  if (!currentBoard || presentation) return;
  if (busy || gesture || pendingInk.size) throw new Error("Bitte zuerst die laufende Änderung und alle Striche speichern.");
  if (inlineEdit) await finishInlineEdit();
  if (!discardDraft()) return;
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) throw new Error("Bitte PNG, JPEG oder WebP bis 10 MiB auswählen.");
  const boardId = currentBoard.id;
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Bilddaten fehlen."));
    reader.onerror = () => reject(new Error("Bilddatei konnte nicht gelesen werden.")); reader.readAsDataURL(file);
  });
  const image = await loadImage(data);
  if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 40_000_000) throw new Error("Bild ist zu groß (maximal 40 Megapixel).");
  const raster = document.createElement("canvas"), context = raster.getContext("2d");
  if (!context) throw new Error("Der Browser unterstützt keinen Bildimport.");
  let scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight)), imageData = "";
  for (let attempt = 0; attempt < 8; attempt++) {
    raster.width = Math.max(1, Math.round(image.naturalWidth * scale)); raster.height = Math.max(1, Math.round(image.naturalHeight * scale));
    context.drawImage(image, 0, 0, raster.width, raster.height); imageData = raster.toDataURL("image/png");
    if (imageData.length <= Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 22) break;
    scale *= .75;
  }
  if (currentBoard?.id !== boardId) throw new Error("Board wurde gewechselt. Bitte das Bild erneut einfügen.");
  const { w, h } = size(), element = newElement("image", { x: view.x + w / view.zoom / 2 - 180, y: view.y + h / view.zoom / 2 - 120 });
  element.w = Math.max(20, Math.min(480, raster.width)); element.h = Math.max(20, element.w * raster.height / raster.width); element.imageData = imageData;
  parseElement(element); await saveElements([element]); choose(new Set([element.id])); setTool("select");
}
document.addEventListener("paste", (event) => {
  const target = event.target;
  if (!currentBoard || presentation || (target instanceof HTMLElement && (target.matches("input, textarea, select") || target.isContentEditable))) return;
  const image = [...(event.clipboardData?.items ?? [])].find((item) => item.kind === "file" && item.type.startsWith("image/"))?.getAsFile();
  if (image) { event.preventDefault(); run(() => insertImage(image)); }
  else if (clipboard.length) { event.preventDefault(); run(pasteSelection); }
});
document.addEventListener("copy", (event) => {
  const target = event.target;
  if (!currentBoard || presentation || !selected.size || (target instanceof HTMLElement && (target.matches("input, textarea, select") || target.isContentEditable))) return;
  try {
    copySelection();
    event.clipboardData?.setData("text/plain", "UniBoard-Auswahl");
    event.preventDefault();
  } catch (error) { report(error); }
});
el("png-export").addEventListener("click", () => run(async () => {
  if (pendingInk.size) throw new Error("Bitte vor dem PNG-Export die ausstehenden Striche speichern.");
  if (!currentBoard || busy) return;
  if (inspectorDirty) throw new Error("Bitte den Textentwurf vor dem PNG-Export übernehmen.");
  const snapshot = await api<Snapshot>(`/boards/${currentBoard.id}`);
  if (!snapshot.elements.length) throw new Error("Das Board ist leer.");
  const map = new Map(snapshot.elements.map((element) => [element.id, element])), box = unionBounds([...map.values()].map((element) => resolveArrow(element, map)));
  const width = box.w + 96, height = box.h + 96, scale = Math.min(2, 8192 / width, 8192 / height, Math.sqrt(16_000_000 / (width * height)));
  const output = svgEl("svg", { xmlns: "http://www.w3.org/2000/svg", width: Math.max(1, Math.ceil(width * scale)), height: Math.max(1, Math.ceil(height * scale)),
    viewBox: `${box.x - 48} ${box.y - 48} ${width} ${height}` });
  output.append(canvas.querySelector("defs")!.cloneNode(true));
  output.append(svgEl("rect", { x: box.x - 48, y: box.y - 48, width, height, fill: "#ffffff" }));
  for (const element of ordered(map)) output.append(drawElement(element, map));
  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(output))}`);
  const raster = document.createElement("canvas"); raster.width = Math.max(1, Math.ceil(width * scale)); raster.height = Math.max(1, Math.ceil(height * scale));
  const context = raster.getContext("2d"); if (!context) throw new Error("PNG-Export wird nicht unterstützt.");
  context.drawImage(image, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => raster.toBlob((value) => value ? resolve(value) : reject(new Error("PNG konnte nicht erzeugt werden.")), "image/png"));
  downloadBlob(blob, `${safeName(snapshot.board.name)}.png`);
}));

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && document.querySelector("[popover]:popover-open")) return;
  const input = event.target instanceof HTMLElement && (event.target.matches("input, textarea, select") || event.target.isContentEditable);
  if (input || document.querySelector("dialog[open]") || !user || !currentBoard) return;
  if (presentation) {
    if (["ArrowRight", "ArrowDown", "PageDown", " "].includes(event.key)) { event.preventDefault(); stepPresentation(1); }
    else if (["ArrowLeft", "ArrowUp", "PageUp"].includes(event.key)) { event.preventDefault(); stepPresentation(-1); }
    else if (event.key === "Escape") { event.preventDefault(); leavePresentation(); }
    return;
  }
  if (event.code === "Space") { space = true; event.preventDefault(); return; }
  if (event.ctrlKey || event.metaKey) {
    const key = event.key.toLowerCase();
    if (["z", "y", "d", "g", "a"].includes(key)) event.preventDefault();
    if (key === "z") run(() => historyAction(event.shiftKey));
    else if (key === "y") run(() => historyAction(true));
    else if (key === "d") run(async () => { copySelection(); await pasteSelection(); });
    else if (key === "g") run(() => groupSelection(event.shiftKey));
    else if (key === "a") choose(new Set(elements.keys()));
    return;
  }
  if (event.altKey) return;
  const shortcuts: Record<string, Tool> = { v: "select", n: "sticky", t: "text", s: "rectangle", o: "ellipse", l: "arrow", p: "stroke", e: "eraser", f: "frame" };
  const next = shortcuts[event.key.toLowerCase()]; if (next) { setTool(next); event.preventDefault(); }
  if (event.key === "Escape") { cancelGesture(); choose(new Set()); setTool("select"); }
  if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); run(deleteSelected); }
});
document.addEventListener("keyup", (event) => { if (event.code === "Space") space = false; });
window.addEventListener("blur", () => { space = false; clearPointers(); });
document.addEventListener("visibilitychange", () => { if (document.hidden) clearPointers(); });
window.addEventListener("beforeunload", (event) => { if (busy || pendingInk.size || inspectorDirty || inlineEdit || el<HTMLTextAreaElement>("comment-text").value.trim()) event.preventDefault(); });
new ResizeObserver(() => { if (presentation) showPresentationFrame(); else scheduleRender(); }).observe(el("canvas-area"));
for (const button of document.querySelectorAll<HTMLButtonElement>("button[data-tool]")) button.addEventListener("click", () => setTool(button.dataset.tool as Tool));
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-close]")) button.addEventListener("click", () => el<HTMLDialogElement>(button.dataset.close!).close());
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-layout]")) button.addEventListener("click", () => run(() => layoutSelection(button.dataset.layout!)));
el("zoom-in").addEventListener("click", () => zoom(1.2)); el("zoom-out").addEventListener("click", () => zoom(1 / 1.2));
el("fit-view").addEventListener("click", fitView); el("delete-element").addEventListener("click", () => run(deleteSelected));
el("deselect").addEventListener("click", () => { choose(new Set()); });
el("undo").addEventListener("click", () => run(() => historyAction(false))); el("redo").addEventListener("click", () => run(() => historyAction(true)));
el("copy-selection").addEventListener("click", () => { try { copySelection(); } catch (error) { report(error); } });
el("paste-selection").addEventListener("click", () => run(pasteSelection));
el("duplicate-selection").addEventListener("click", () => run(async () => { copySelection(); await pasteSelection(); }));
el("group-selection").addEventListener("click", () => run(() => groupSelection(false)));
el("ungroup-selection").addEventListener("click", () => run(() => groupSelection(true)));
el("select-all").addEventListener("click", () => { choose(new Set(elements.keys())); });
el("help-button").addEventListener("click", () => el<HTMLDialogElement>("help-dialog").showModal());
el("add-user").addEventListener("click", () => el<HTMLDialogElement>("user-dialog").showModal());
function showBoardDialog() {
  if (pendingInk.size) { notify("Bitte zuerst die ausstehenden Striche speichern."); return; }
  el<HTMLDialogElement>("board-dialog").showModal(); el<HTMLInputElement>("board-name").focus();
}
el("new-board").addEventListener("click", showBoardDialog); el("first-board").addEventListener("click", showBoardDialog);
el("board-form").addEventListener("submit", (event) => {
  event.preventDefault(); run(async () => {
    const result = await api<{ board: Board }>("/boards", "POST", { name: el<HTMLInputElement>("board-name").value });
    el<HTMLDialogElement>("board-dialog").close(); el<HTMLFormElement>("board-form").reset();
    await loadBoards(false); await openBoard(result.board);
  });
});
el("user-form").addEventListener("submit", (event) => {
  event.preventDefault(); run(async () => {
    const username = el<HTMLInputElement>("new-username").value, password = el<HTMLInputElement>("new-password").value;
    await api("/users", "POST", { username, password });
    el<HTMLDialogElement>("user-dialog").close(); el<HTMLFormElement>("user-form").reset(); notify(`Konto „${username}“ wurde erstellt.`, true);
  });
});
el("logout").addEventListener("click", () => run(async () => {
  if (pendingInk.size) throw new Error("Ausstehende Striche vor dem Abmelden speichern oder lokal sichern und danach die Seite neu laden.");
  if (busy || !discardDraft()) return; await api("/logout", "POST", {}); signedOut();
}));
el("auth-form").addEventListener("submit", (event) => {
  event.preventDefault(); run(async () => {
    const button = el<HTMLButtonElement>("auth-submit"); button.disabled = true; el("auth-error").textContent = "";
    try {
      const data = { username: el<HTMLInputElement>("username").value, password: el<HTMLInputElement>("password").value, token: el<HTMLInputElement>("setup-token").value };
      const result = await api<{ user: User }>(setup ? "/setup" : "/login", "POST", data);
      el<HTMLInputElement>("password").value = ""; el<HTMLInputElement>("setup-token").value = "";
      setup = false; configureAuth(); await sessionStart(result.user);
    } catch (error) { el("auth-error").textContent = error instanceof Error ? error.message : "Anmeldung fehlgeschlagen."; throw error; }
    finally { button.disabled = false; }
  });
});
initializeToolbarPreferences();
function configureAuth() {
  el("setup-field").hidden = !setup; el<HTMLInputElement>("setup-token").required = setup;
  el("auth-title").textContent = setup ? "Euren Raum einrichten" : "Anmelden";
  el("auth-description").textContent = setup ? "Lege das erste Administratorkonto mit dem Schlüssel aus der Serverkonsole an." :
    demoAccountsEnabled ? "Unsicherer Testbetrieb mit vorbereiteten Demokonten. Keine vertraulichen Inhalte verwenden." : "Melde dich mit deinem persönlichen Konto an.";
  el("auth-submit").textContent = setup ? "Administratorkonto erstellen →" : "Anmelden →";
  el<HTMLInputElement>("password").autocomplete = setup ? "new-password" : "current-password";
  el<HTMLInputElement>("password").minLength = !setup && demoAccountsEnabled ? 3 : 12;
}
run(async () => {
  const status = await api<{ setupRequired: boolean; demoAccountsEnabled: boolean }>("/status");
  setup = status.setupRequired; demoAccountsEnabled = status.demoAccountsEnabled; configureAuth();
  if (!setup) { try { const result = await api<{ user: User }>("/me"); await sessionStart(result.user); } catch (error) { if (!(error instanceof ApiError && error.status === 401)) throw error; } }
});
