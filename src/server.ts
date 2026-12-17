import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { MAX_ELEMENTS, MAX_IMPORT_BYTES, isRecord, parseComment, parseElement, parseImport, validId, validateBindings } from "./model.js";
import type { BoardComment, BoardElement, ElementChange, ElementUpdate, Presence, TimerState, User } from "./model.js";
import { resolveArrow } from "./geometry.js";
import { normalizeUsername, parseDemoAccounts } from "./accounts.js";

const derive = promisify(scrypt);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_BODY = 2 * 1024 * 1024;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

class HttpError extends Error {
  readonly status: number;
  readonly retryAfter: number | undefined;
  constructor(status: number, message: string, retryAfter?: number) {
    super(message); this.status = status; this.retryAfter = retryAfter;
  }
}

interface UserRow { id: string; username: string; salt: string; password: string; admin: number }
interface SessionRow { id: string; username: string; admin: number; expires: number }
interface ElementRow { data: string; version: number; deleted: number }
interface Options {
  dataDir?: string;
  setupToken?: string;
  tls?: { key: Buffer; cert: Buffer };
  publicOrigin?: string;
  demoAccountsJson?: string;
  allowInsecureDemoAccounts?: boolean;
}

export async function createApplication(options: Options = {}) {
  if (Boolean(options.allowInsecureDemoAccounts) !== (options.demoAccountsJson !== undefined)) {
    throw new Error("Demo-Konten erfordern DEMO_ACCOUNTS_JSON und die ausdrueckliche Freigabe ALLOW_INSECURE_DEMO_ACCOUNTS=true.");
  }
  const demoAccounts = options.demoAccountsJson === undefined ? [] : parseDemoAccounts(options.demoAccountsJson);
  const demoUsernames = new Set(demoAccounts.map((account) => account.username));
  const publicOrigin = options.publicOrigin;
  if (publicOrigin !== undefined) {
    const url = new URL(publicOrigin);
    if (url.protocol !== "https:" || url.origin !== publicOrigin) {
      throw new Error("PUBLIC_ORIGIN muss ein HTTPS-Ursprung ohne Pfad oder abschliessenden Schraegstrich sein.");
    }
  }
  const secureCookies = Boolean(options.tls || publicOrigin);
  const dataDir = options.dataDir ?? resolve(process.env.DATA_DIR ?? join(root, "data"));
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, "uniboard.sqlite"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT OR IGNORE INTO meta VALUES ('schema', '1');
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE,
      salt TEXT NOT NULL, password TEXT NOT NULL, admin INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS boards (id TEXT PRIMARY KEY, name TEXT NOT NULL, updatedAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS elements (
      board_id TEXT NOT NULL REFERENCES boards(id), id TEXT NOT NULL,
      data TEXT NOT NULL, version INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (board_id, id)
    );
  `);
  const schema = db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as { value: string };
  if (!["1", "2"].includes(schema.value)) { db.close(); throw new Error("Nicht unterstuetzte Datenbankversion."); }
  db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS comments (
      board_id TEXT NOT NULL REFERENCES boards(id), id TEXT NOT NULL,
      element_id TEXT NOT NULL, user_id TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (board_id, id)
    );
    CREATE TABLE IF NOT EXISTS timers (
      board_id TEXT PRIMARY KEY REFERENCES boards(id), data TEXT NOT NULL
    );
    UPDATE meta SET value = '2' WHERE key = 'schema';
    COMMIT;
  `);
  if (demoAccounts.length) {
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const account of demoAccounts) {
        const existing = db.prepare("SELECT * FROM users WHERE username = ?").get(account.username) as UserRow | undefined;
        if (existing && (existing.salt !== account.salt || existing.password !== account.passwordHash ||
            existing.admin !== Number(account.admin))) {
          db.prepare("DELETE FROM sessions WHERE user_id = ?").run(existing.id);
        }
        db.prepare(`INSERT INTO users VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(username) DO UPDATE SET salt = excluded.salt, password = excluded.password, admin = excluded.admin`)
          .run(randomUUID(), account.username, account.salt, account.passwordHash, Number(account.admin));
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK"); db.close(); throw error;
    }
  }
  const setupToken = options.setupToken ?? randomBytes(24).toString("base64url");
  const dummySalt = randomBytes(16).toString("hex");
  const dummyPassword = (await derive("not-a-real-password", dummySalt, 64)) as Buffer;
  const streams = new Map<ServerResponse, { session: string; user: User }>();
  const presences = new Map<string, { presence: Presence; session: string }>();
  const attempts = new Map<string, { count: number; until: number }>();
  const needsSetup = () => !(db.prepare("SELECT 1 FROM users LIMIT 1").get());
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };
  const sessionId = (req: IncomingMessage) => {
    const cookie = (req.headers.cookie ?? "").split(";").map((part) => part.trim())
      .find((part) => part.startsWith("uniboard_session="));
    const raw = cookie?.slice("uniboard_session=".length);
    return raw && /^[a-f0-9]{64}$/.test(raw) ? hash(raw) : "";
  };
  const getUser = (req: IncomingMessage): User => {
    const row = db.prepare(`SELECT u.id, u.username, u.admin, s.expires
      FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`).get(sessionId(req)) as
      SessionRow | undefined;
    if (!row || row.expires <= Date.now()) throw new HttpError(401, "Bitte erneut anmelden.");
    return { id: row.id, username: row.username, admin: Boolean(row.admin) };
  };
  const body = async (req: IncomingMessage, limit = MAX_BODY): Promise<Record<string, unknown>> => {
    if (!req.headers["content-type"]?.startsWith("application/json")) {
      throw new HttpError(415, "Content-Type application/json ist erforderlich.");
    }
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      size += Buffer.byteLength(chunk);
      if (size > limit) throw new HttpError(413, `Anfrage ist groesser als ${Math.floor(limit / 1024 / 1024)} MiB.`);
      chunks.push(Buffer.from(chunk));
    }
    let result: unknown;
    try { result = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { throw new HttpError(400, "Ungueltiges JSON."); }
    if (!isRecord(result)) throw new HttpError(400, "JSON-Objekt erwartet.");
    return result;
  };
  const limited = (key: string, maximum = 20, windowMs = 900_000) => {
    const now = Date.now();
    for (const [id, entry] of attempts) if (entry.until <= now) attempts.delete(id);
    const entry = attempts.get(key);
    if ((entry?.count ?? 0) >= maximum || (!entry && attempts.size >= 5000)) {
      const seconds = Math.max(1, Math.ceil(((entry?.until ?? now + windowMs) - now) / 1000));
      throw new HttpError(429, `Zu viele Versuche. Bitte nach ${seconds} Sekunden erneut versuchen.`, seconds);
    }
    const reserved = entry ?? { count: 0, until: now + windowMs };
    reserved.count++;
    attempts.set(key, reserved);
    return reserved;
  };
  const credentials = (input: Record<string, unknown>, demoLogin = false) => {
    const username = parse(() => normalizeUsername(input.username));
    const minimum = demoLogin ? 3 : 12;
    if (typeof input.password !== "string" || input.password.length < minimum || input.password.length > 200) {
      throw new HttpError(400, `Passwort muss ${minimum}-200 Zeichen enthalten.`);
    }
    return { username, password: input.password };
  };
  const createUser = async (input: Record<string, unknown>, admin: boolean) => {
    const { username, password } = credentials(input);
    const salt = randomBytes(16).toString("hex");
    const derived = (await derive(password, salt, 64)) as Buffer;
    if (admin && !needsSetup()) throw new HttpError(409, "Einrichtung wurde bereits abgeschlossen.");
    if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(username)) {
      throw new HttpError(409, "Benutzername ist bereits vergeben.");
    }
    const user: User = { id: randomUUID(), username, admin };
    db.prepare("INSERT INTO users VALUES (?, ?, ?, ?, ?)").run(user.id, username, salt, derived.toString("hex"), Number(admin));
    return user;
  };
  const startSession = (res: ServerResponse, user: User) => {
    db.prepare("DELETE FROM sessions WHERE expires <= ?").run(Date.now());
    const token = randomBytes(32).toString("hex");
    db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(hash(token), user.id, Date.now() + SESSION_MS);
    res.setHeader("Set-Cookie", `uniboard_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secureCookies ? "; Secure" : ""}`);
    json(res, 200, { user });
  };
  const send = (res: ServerResponse, event: string, value: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);
    if (res.writableLength > 1024 * 1024) res.destroy();
  };
  const broadcast = (value: unknown) => {
    if (isRecord(value) && typeof value.boardId === "string" && Buffer.byteLength(JSON.stringify(value)) > 512 * 1024) {
      value = { type: "refresh", boardId: value.boardId };
    }
    for (const res of streams.keys()) send(res, "change", value);
  };
  const boardExists = (id: string) => {
    if (!validId(id) || !db.prepare("SELECT 1 FROM boards WHERE id = ?").get(id)) {
      throw new HttpError(404, "Board nicht gefunden.");
    }
  };
  const parse = <T>(fn: () => T): T => {
    try { return fn(); }
    catch (error) {
      if (error instanceof Error) throw new HttpError(400, error.message);
      throw error;
    }
  };
  const readElements = (boardId: string) => {
    const rows = db.prepare("SELECT data FROM elements WHERE board_id = ? AND deleted = 0 ORDER BY rowid").all(boardId) as { data: string }[];
    return new Map(rows.map((row) => {
      const element = JSON.parse(row.data) as BoardElement;
      return [element.id, element];
    }));
  };
  const readComments = (boardId: string): BoardComment[] =>
    (db.prepare("SELECT data FROM comments WHERE board_id = ? ORDER BY rowid").all(boardId) as { data: string }[])
      .map((row) => JSON.parse(row.data) as BoardComment);
  const readTimer = (boardId: string): TimerState => {
    const row = db.prepare("SELECT data FROM timers WHERE board_id = ?").get(boardId) as { data: string } | undefined;
    return row ? JSON.parse(row.data) as TimerState : { endsAt: null, remainingMs: 300_000, version: 0 };
  };
  const ensureSize = (name: string, elements: Map<string, BoardElement>, comments: BoardComment[]) => {
    const serialized = JSON.stringify({ format: "uniboard", version: 2, name, elements: [...elements.values()], comments }, null, 2);
    if (Buffer.byteLength(serialized) > MAX_IMPORT_BYTES - 1024) throw new HttpError(413, "Board ist zu gross fuer einen sicheren 32-MiB-Export. Bitte Bilder oder Striche auf mehrere Boards verteilen.");
  };
  const applyBatch = (boardId: string, incoming: unknown): ElementUpdate[] => {
    if (!Array.isArray(incoming) || !incoming.length || incoming.length > MAX_ELEMENTS) throw new HttpError(400, "Aenderung muss 1-2000 Objekte enthalten.");
    const changes: ElementChange[] = incoming.map((change: unknown) => {
      if (!isRecord(change) || !validId(change.id) || typeof change.expectedVersion !== "number" ||
          !Number.isSafeInteger(change.expectedVersion) || change.expectedVersion < 0 ||
          (change.element !== null && !isRecord(change.element))) throw new HttpError(400, "Ungueltige Objektaenderung.");
      const element = change.element === null ? null : parse(() => parseElement(change.element));
      if (element && (element.id !== change.id || element.version !== change.expectedVersion)) throw new HttpError(400, "Objekt-ID oder Version passt nicht zur Aenderung.");
      return { id: change.id, expectedVersion: change.expectedVersion, element };
    });
    if (new Set(changes.map((change) => change.id)).size !== changes.length) throw new HttpError(400, "Objekte duerfen je Aktion nur einmal vorkommen.");
    const previous = readElements(boardId);
    const next = new Map(previous);
    const updates = new Map<string, ElementUpdate>();
    for (const change of changes) {
      const row = db.prepare("SELECT version, deleted FROM elements WHERE board_id = ? AND id = ?").get(boardId, change.id) as
        { version: number; deleted: number } | undefined;
      if ((row?.version ?? 0) !== change.expectedVersion || (!change.element && (!row || row.deleted))) {
        throw new HttpError(409, "Mindestens ein Objekt wurde zwischenzeitlich geaendert. Die gesamte Aktion wurde verworfen.");
      }
      const original = previous.get(change.id);
      if (original?.locked) {
        const unlocked = change.element && !change.element.locked &&
          JSON.stringify(parseElement({ ...original, locked: false, version: 0 })) ===
          JSON.stringify(parseElement({ ...change.element, version: 0 }));
        if (!unlocked) throw new HttpError(409, "Gesperrte Objekte zuerst entsperren. Die gesamte Aktion wurde verworfen.");
      }
      const version = (row?.version ?? 0) + 1;
      const element = change.element ? { ...change.element, version } : null;
      if (element) next.set(change.id, element); else next.delete(change.id);
      updates.set(change.id, { id: change.id, version, element });
    }
    if (next.size > MAX_ELEMENTS) throw new HttpError(409, `Maximal ${MAX_ELEMENTS} Objekte pro Board.`);
    for (const element of next.values()) {
      if (!element.parentId || next.has(element.parentId) || !changes.some((change) => change.id === element.parentId && !change.element)) continue;
      const detached = { ...element, version: updates.get(element.id)?.version ?? element.version + 1 };
      delete detached.parentId;
      next.set(detached.id, detached);
      updates.set(detached.id, { id: detached.id, version: detached.version, element: detached });
    }
    for (const element of next.values()) {
      if (element.kind !== "arrow") continue;
      let candidate = { ...element };
      for (const field of ["startBinding", "endBinding"] as const) {
        const binding = candidate[field];
        if (binding && !next.has(binding.elementId) && changes.some((change) => change.id === binding.elementId && !change.element)) {
          candidate = resolveArrow(candidate, previous);
          delete candidate[field];
        }
      }
      candidate = resolveArrow(candidate, next);
      if (JSON.stringify(candidate) !== JSON.stringify(element)) {
        candidate.version = updates.get(element.id)?.version ?? element.version + 1;
        candidate = parse(() => parseElement(candidate));
        next.set(candidate.id, candidate);
        updates.set(candidate.id, { id: candidate.id, version: candidate.version, element: candidate });
      }
    }
    parse(() => validateBindings(next));
    const board = db.prepare("SELECT name FROM boards WHERE id = ?").get(boardId) as { name: string };
    ensureSize(board.name, next, readComments(boardId));
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const update of updates.values()) {
        if (update.element) {
          db.prepare(`INSERT INTO elements VALUES (?, ?, ?, ?, 0)
            ON CONFLICT(board_id, id) DO UPDATE SET data = excluded.data, version = excluded.version, deleted = 0`)
            .run(boardId, update.id, JSON.stringify(update.element), update.version);
        } else {
          db.prepare("UPDATE elements SET deleted = 1, version = ? WHERE board_id = ? AND id = ?").run(update.version, boardId, update.id);
        }
      }
      db.prepare("UPDATE boards SET updatedAt = ? WHERE id = ?").run(Date.now(), boardId);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    return [...updates.values()].map((update) => ({ ...update, previous: previous.get(update.id) ?? null }));
  };
  const leavePresence = (id: string) => {
    const entry = presences.get(id);
    if (!entry) return;
    presences.delete(id);
    broadcast({ type: "presence", boardId: entry.presence.boardId, id, presence: null });
  };

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname;
      const method = req.method ?? "GET";
      if (!["GET", "HEAD"].includes(method)) {
        const origin = req.headers.origin;
        const expected = publicOrigin ?? `${options.tls ? "https" : "http"}://${req.headers.host}`;
        if (origin && origin !== expected) throw new HttpError(403, "Fremder Ursprung ist nicht erlaubt.");
        if (req.headers["sec-fetch-site"] === "cross-site") throw new HttpError(403, "Seitenuebergreifende Anfrage abgelehnt.");
      }
      if (path === "/api/status" && method === "GET") {
        json(res, 200, { setupRequired: needsSetup(), version: "2.0.0", demoAccountsEnabled: demoAccounts.length > 0 }); return;
      }
      if (path === "/api/setup" && method === "POST") {
        limited(`setup:${req.socket.remoteAddress ?? "unknown"}`);
        const input = await body(req);
        if (!needsSetup()) throw new HttpError(409, "Einrichtung bereits abgeschlossen.");
        if (typeof input.token !== "string" || input.token.length > 200 ||
            !timingSafeEqual(Buffer.from(hash(input.token)), Buffer.from(hash(setupToken)))) {
          throw new HttpError(403, "Einrichtungsschluessel ist ungueltig. Siehe Serverkonsole.");
        }
        startSession(res, await createUser(input, true)); return;
      }
      if (path === "/api/login" && method === "POST") {
        const input = await body(req);
        const name = parse(() => normalizeUsername(input.username));
        const { username, password } = credentials(input, demoUsernames.has(name));
        // Reserve before scrypt so concurrent requests cannot bypass the limit.
        const key = `login:${username}`;
        const attempt = limited(key);
        const row = db.prepare("SELECT * FROM users WHERE username = ?").get(username) as UserRow | undefined;
        const derived = (await derive(password, row?.salt ?? dummySalt, 64)) as Buffer;
        const expected = row ? Buffer.from(row.password, "hex") : dummyPassword;
        if (!timingSafeEqual(derived, expected) || !row) throw new HttpError(401, "Benutzername oder Passwort ist falsch.");
        attempt.count--;
        if (attempt.count === 0 && attempts.get(key) === attempt) attempts.delete(key);
        startSession(res, { id: row.id, username: row.username, admin: Boolean(row.admin) }); return;
      }
      if (path.startsWith("/api/")) {
        const user = getUser(req);
        if (path === "/api/me" && method === "GET") { json(res, 200, { user }); return; }
        if (path === "/api/logout" && method === "POST") {
          const session = sessionId(req);
          db.prepare("DELETE FROM sessions WHERE token = ?").run(session);
          for (const [id, entry] of presences) if (entry.session === session) leavePresence(id);
          for (const [stream, connection] of streams) if (connection.session === session) stream.end();
          res.setHeader("Set-Cookie", `uniboard_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureCookies ? "; Secure" : ""}`);
          json(res, 200, { ok: true }); return;
        }
        if (path === "/api/users" && method === "POST") {
          if (!user.admin) throw new HttpError(403, "Nur Administratoren koennen Konten erstellen.");
          limited(`users:${user.id}`);
          json(res, 201, { user: await createUser(await body(req), false) }); return;
        }
        if (path === "/api/events" && method === "GET") {
          if (streams.size >= 100 || [...streams.values()].filter((s) => s.user.id === user.id).length >= 8) {
            throw new HttpError(429, "Zu viele Live-Verbindungen.");
          }
          res.writeHead(200, { "Content-Type": "text/event-stream", "Connection": "keep-alive", "X-Accel-Buffering": "no" });
          streams.set(res, { session: sessionId(req), user });
          send(res, "sync", {});
          res.on("close", () => streams.delete(res));
          return;
        }
        if (path === "/api/boards" && method === "GET") {
          json(res, 200, { boards: db.prepare("SELECT * FROM boards ORDER BY updatedAt DESC").all() }); return;
        }
        if (path === "/api/boards" && method === "POST") {
          const input = await body(req, MAX_IMPORT_BYTES + 1024);
          const imported = input.document !== undefined ? parse(() => parseImport(input.document)) : null;
          const name = imported?.name ?? (typeof input.name === "string" ? input.name.trim() : "");
          if (!name || name.length > 100) throw new HttpError(400, "Boardname muss 1-100 Zeichen enthalten.");
          const count = db.prepare("SELECT count(*) AS n FROM boards").get() as { n: number };
          if (count.n >= 200) throw new HttpError(409, "Maximal 200 Boards erlaubt.");
          const board = { id: randomUUID(), name, updatedAt: Date.now() };
          const normalizedElements = (imported?.elements ?? []).map((element) => ({ ...element, version: 1 }));
          const normalizedComments: BoardComment[] = (imported?.comments ?? []).map((comment) => ({ ...comment, userId: "", imported: true }));
          ensureSize(name, new Map(normalizedElements.map((element) => [element.id, element])), normalizedComments);
          db.exec("BEGIN IMMEDIATE");
          try {
            db.prepare("INSERT INTO boards VALUES (?, ?, ?)").run(board.id, board.name, board.updatedAt);
            for (const element of normalizedElements) {
              db.prepare("INSERT INTO elements VALUES (?, ?, ?, 1, 0)").run(board.id, element.id, JSON.stringify(element));
            }
            for (const comment of normalizedComments) {
              db.prepare("INSERT INTO comments VALUES (?, ?, ?, ?, ?)").run(board.id, comment.id, comment.elementId, "", JSON.stringify(comment));
            }
            db.exec("COMMIT");
          } catch (error) { db.exec("ROLLBACK"); throw error; }
          broadcast({ type: "boards" }); json(res, 201, { board }); return;
        }
        const extra = /^\/api\/boards\/([a-zA-Z0-9_-]{1,80})\/(changes|comments|presence|timer)(?:\/([a-zA-Z0-9_-]{1,80}))?$/.exec(path);
        if (extra) {
          const boardId = extra[1]!, action = extra[2], itemId = extra[3];
          boardExists(boardId);
          if (action === "changes" && !itemId && method === "POST") {
            const input = await body(req, MAX_IMPORT_BYTES + 1024);
            const updates = applyBatch(boardId, input.changes);
            broadcast({ type: "batch", boardId, updates });
            json(res, 200, { updates }); return;
          }
          if (action === "comments" && !itemId && method === "POST") {
            limited(`comments:${user.id}`, 60, 60_000);
            const input = await body(req);
            const elements = readElements(boardId);
            if (typeof input.elementId !== "string" || !elements.has(input.elementId)) throw new HttpError(404, "Kommentarobjekt nicht gefunden.");
            const comments = readComments(boardId);
            if (comments.length >= 500) throw new HttpError(409, "Maximal 500 Kommentare pro Board.");
            const comment = parse(() => parseComment({ id: randomUUID(), elementId: input.elementId,
              userId: user.id, author: user.username, text: input.text, createdAt: Date.now() }));
            const board = db.prepare("SELECT name FROM boards WHERE id = ?").get(boardId) as { name: string };
            ensureSize(board.name, elements, [...comments, comment]);
            db.prepare("INSERT INTO comments VALUES (?, ?, ?, ?, ?)").run(boardId, comment.id, comment.elementId, user.id, JSON.stringify(comment));
            broadcast({ type: "comment", boardId, comment });
            json(res, 201, { comment }); return;
          }
          if (action === "comments" && itemId && method === "DELETE") {
            const row = db.prepare("SELECT user_id FROM comments WHERE board_id = ? AND id = ?").get(boardId, itemId) as { user_id: string } | undefined;
            if (!row) throw new HttpError(404, "Kommentar nicht gefunden.");
            if (row.user_id !== user.id && !user.admin) throw new HttpError(403, "Nur eigene Kommentare koennen geloescht werden.");
            db.prepare("DELETE FROM comments WHERE board_id = ? AND id = ?").run(boardId, itemId);
            broadcast({ type: "comment-delete", boardId, id: itemId });
            json(res, 200, { ok: true }); return;
          }
          if (action === "presence" && !itemId && method === "POST") {
            limited(`presence:${user.id}`, 120, 10_000);
            const input = await body(req);
            if (!validId(input.clientId)) throw new HttpError(400, "Ungueltige Client-ID.");
            const id = `${user.id}:${input.clientId}`;
            if (input.leave === true) { leavePresence(id); json(res, 200, { ok: true }); return; }
            if (typeof input.x !== "number" || typeof input.y !== "number" || !Number.isFinite(input.x) || !Number.isFinite(input.y) ||
                Math.abs(input.x) > 100_000 || Math.abs(input.y) > 100_000) throw new HttpError(400, "Ungueltige Cursorposition.");
            const old = presences.get(id);
            if (old && old.presence.boardId !== boardId) leavePresence(id);
            if (!old && presences.size >= 200) throw new HttpError(429, "Zu viele aktive Mauszeiger.");
            const presence: Presence = { id, clientId: input.clientId, userId: user.id, username: user.username,
              boardId, x: input.x, y: input.y, lastSeen: Date.now() };
            presences.set(id, { presence, session: sessionId(req) });
            broadcast({ type: "presence", boardId, presence });
            json(res, 200, { ok: true }); return;
          }
          if (action === "timer" && !itemId && method === "POST") {
            const input = await body(req);
            const timer = readTimer(boardId);
            if (input.version !== timer.version) throw new HttpError(409, "Timer wurde zwischenzeitlich geaendert.");
            const seconds = input.durationSeconds;
            if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 1 || seconds > 7200) throw new HttpError(400, "Timerdauer muss 1-7200 Sekunden betragen.");
            const now = Date.now();
            if (input.action === "start") {
              if (timer.endsAt !== null && timer.endsAt > now) throw new HttpError(409, "Timer laeuft bereits.");
              const remaining = timer.endsAt === null && timer.remainingMs > 0 ? timer.remainingMs : seconds * 1000;
              timer.endsAt = now + remaining;
              timer.remainingMs = remaining;
            } else if (input.action === "pause") {
              timer.remainingMs = timer.endsAt === null ? timer.remainingMs : Math.max(0, timer.endsAt - now);
              timer.endsAt = null;
            } else if (input.action === "reset") { timer.endsAt = null; timer.remainingMs = seconds * 1000; }
            else throw new HttpError(400, "Unbekannte Timeraktion.");
            timer.version++;
            db.prepare("INSERT INTO timers VALUES (?, ?) ON CONFLICT(board_id) DO UPDATE SET data = excluded.data").run(boardId, JSON.stringify(timer));
            broadcast({ type: "timer", boardId, timer, serverNow: now });
            json(res, 200, { timer, serverNow: now }); return;
          }
          throw new HttpError(404, "API-Endpunkt nicht gefunden.");
        }
        const match = /^\/api\/boards\/([a-zA-Z0-9_-]{1,80})(?:\/elements(?:\/([a-zA-Z0-9_-]{1,80}))?)?$/.exec(path);
        if (match) {
          const boardId = match[1]!;
          const elementId = match[2];
          boardExists(boardId);
          if (path === `/api/boards/${boardId}` && method === "GET") {
            const board = db.prepare("SELECT * FROM boards WHERE id = ?").get(boardId);
            const deleted = db.prepare("SELECT id, version FROM elements WHERE board_id = ? AND deleted = 1").all(boardId);
            json(res, 200, { board, elements: [...readElements(boardId).values()], deleted, comments: readComments(boardId),
              timer: readTimer(boardId), presences: [...presences.values()].map((entry) => entry.presence).filter((presence) => presence.boardId === boardId),
              serverNow: Date.now() }); return;
          }
          if (!elementId && path.endsWith("/elements") && method === "POST") {
            const input = await body(req);
            const element = parse(() => parseElement(input));
            if (element.version !== 0) throw new HttpError(409, "Neue Objekte muessen Version 0 haben.");
            if (db.prepare("SELECT 1 FROM elements WHERE board_id = ? AND id = ?").get(boardId, element.id)) {
              throw new HttpError(409, "Objekt-ID ist bereits vergeben.");
            }
            const updates = applyBatch(boardId, [{ id: element.id, expectedVersion: 0, element }]);
            const saved = updates.find((update) => update.id === element.id)!.element!;
            broadcast({ type: "upsert", boardId, element: saved });
            if (updates.length > 1) broadcast({ type: "batch", boardId, updates });
            json(res, 201, { element: saved }); return;
          }
          if (elementId && (method === "PUT" || method === "DELETE")) {
            const input = await body(req);
            const row = db.prepare("SELECT data, version, deleted FROM elements WHERE board_id = ? AND id = ?").get(boardId, elementId) as ElementRow | undefined;
            if (!row || row.deleted) throw new HttpError(409, "Objekt wurde bereits geloescht. Board wird aktualisiert.");
            if (input.version !== row.version) throw new HttpError(409, "Objekt wurde zwischenzeitlich geaendert. Bitte erneut versuchen.");
            if (method === "DELETE") {
              const updates = applyBatch(boardId, [{ id: elementId, expectedVersion: input.version, element: null }]);
              broadcast({ type: "delete", boardId, id: elementId, version: row.version + 1 });
              if (updates.length > 1) broadcast({ type: "batch", boardId, updates });
              json(res, 200, { ok: true });
            } else {
              const element = parse(() => parseElement(input));
              if (element.id !== elementId) throw new HttpError(400, "Objekt-ID passt nicht zur URL.");
              const updates = applyBatch(boardId, [{ id: elementId, expectedVersion: row.version, element }]);
              const saved = updates.find((update) => update.id === elementId)!.element!;
              broadcast({ type: "upsert", boardId, element: saved });
              if (updates.length > 1) broadcast({ type: "batch", boardId, updates });
              json(res, 200, { element: saved });
            }
            return;
          }
        }
        throw new HttpError(404, "API-Endpunkt nicht gefunden.");
      }
      if (!["GET", "HEAD"].includes(method)) throw new HttpError(405, "Methode nicht erlaubt.");
      const assets: Record<string, [string, string]> = {
        "/": [join(root, "public", "index.html"), "text/html; charset=utf-8"],
        "/styles.css": [join(root, "public", "styles.css"), "text/css; charset=utf-8"],
        "/client.js": [join(root, "dist", "client.js"), "text/javascript; charset=utf-8"],
        "/model.js": [join(root, "dist", "model.js"), "text/javascript; charset=utf-8"],
        "/geometry.js": [join(root, "dist", "geometry.js"), "text/javascript; charset=utf-8"],
        "/whiteboard.js": [join(root, "dist", "whiteboard.js"), "text/javascript; charset=utf-8"],
        "/input.js": [join(root, "dist", "input.js"), "text/javascript; charset=utf-8"]
      };
      if (path === "/favicon.ico") { res.writeHead(204); res.end(); return; }
      const asset = assets[path];
      if (!asset) throw new HttpError(404, "Datei nicht gefunden.");
      const content = readFileSync(asset[0]);
      res.writeHead(200, { "Content-Type": asset[1] });
      res.end(method === "HEAD" ? undefined : content);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) console.error("Serverfehler:", error);
      if (res.headersSent) { res.destroy(); return; }
      if (error instanceof HttpError && error.retryAfter !== undefined) res.setHeader("Retry-After", error.retryAfter);
      json(res, status, { error: error instanceof HttpError ? error.message : "Interner Serverfehler. Siehe Serverkonsole." });
    }
  };
  const server = options.tls ? createHttpsServer(options.tls, handler) : createHttpServer(handler);
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  const heartbeat = setInterval(() => {
    db.prepare("DELETE FROM sessions WHERE expires <= ?").run(Date.now());
    for (const [id, entry] of presences) {
      if (entry.presence.lastSeen < Date.now() - 15_000 || !db.prepare("SELECT 1 FROM sessions WHERE token = ?").get(entry.session)) leavePresence(id);
    }
    for (const [res, connection] of streams) {
      if (!db.prepare("SELECT 1 FROM sessions WHERE token = ?").get(connection.session)) res.end();
      else send(res, "heartbeat", {});
    }
  }, 5000);
  heartbeat.unref();
  return {
    server, setupToken, needsSetup,
    close: async () => {
      clearInterval(heartbeat);
      for (const res of streams.keys()) res.end();
      await new Promise<void>((done, reject) => {
        server.close((error) => error ? reject(error) : done());
        server.closeAllConnections();
      });
      db.close();
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const host = process.env.HOST ?? "127.0.0.1";
  const port = Number(process.env.PORT ?? 4310);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT muss zwischen 1 und 65535 liegen.");
  if (Boolean(process.env.TLS_KEY) !== Boolean(process.env.TLS_CERT)) throw new Error("TLS_KEY und TLS_CERT muessen gemeinsam gesetzt werden.");
  const tls = process.env.TLS_KEY && process.env.TLS_CERT
    ? { key: readFileSync(process.env.TLS_KEY), cert: readFileSync(process.env.TLS_CERT) } : undefined;
  const publicOrigin = process.env.PUBLIC_ORIGIN ?? process.env.RENDER_EXTERNAL_URL;
  if (process.env.RENDER === "true" && !publicOrigin) throw new Error("Render benoetigt PUBLIC_ORIGIN oder RENDER_EXTERNAL_URL fuer HTTPS.");
  if (process.env.ALLOW_INSECURE_DEMO_ACCOUNTS !== undefined &&
      !["true", "false"].includes(process.env.ALLOW_INSECURE_DEMO_ACCOUNTS)) {
    throw new Error("ALLOW_INSECURE_DEMO_ACCOUNTS muss true oder false sein.");
  }
  const app = await createApplication({
    ...(tls ? { tls } : {}),
    ...(publicOrigin !== undefined ? { publicOrigin } : {}),
    ...(process.env.DEMO_ACCOUNTS_JSON !== undefined ? { demoAccountsJson: process.env.DEMO_ACCOUNTS_JSON } : {}),
    allowInsecureDemoAccounts: process.env.ALLOW_INSECURE_DEMO_ACCOUNTS === "true"
  });
  app.server.on("error", (error) => { console.error("Server konnte nicht starten:", error); process.exitCode = 1; });
  app.server.listen(port, host, () => {
    console.log(`UniBoard: ${tls ? "https" : "http"}://${host}:${port}`);
    if (process.env.ALLOW_INSECURE_DEMO_ACCOUNTS === "true") {
      console.warn("UNSICHERER DEMO-MODUS: Benutzername = Passwort. Nur fuer Tests ohne sensible Inhalte verwenden, auch Administratorkonten sind leicht erratbar.");
    }
    if (app.needsSetup()) console.log(`Einrichtungsschluessel (nur fuer das erste Administratorkonto): ${app.setupToken}`);
    if (!tls && !publicOrigin && host !== "127.0.0.1" && host !== "::1") console.warn("WARNUNG: HTTP ist unverschluesselt. Nur in einem vertrauenswuerdigen, isolierten LAN verwenden; fuer Passwoerter im Netz HTTPS konfigurieren.");
    if (process.env.RENDER === "true") console.warn("DEMO: Ohne persistente Disk gehen Konten und Boards bei Neustarts, Deployments oder Ruhemodus verloren. Wichtige Boards als JSON exportieren.");
  });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await app.close();
  };
  process.on("SIGINT", () => { void stop().catch((error: unknown) => { console.error(error); process.exitCode = 1; }); });
  process.on("SIGTERM", () => { void stop().catch((error: unknown) => { console.error(error); process.exitCode = 1; }); });
}
