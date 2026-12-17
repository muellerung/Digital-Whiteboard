import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { createApplication } from "../dist/server.js";
import { MAX_ELEMENTS, MAX_IMPORT_BYTES, orderedElements, parseElement, parseImport } from "../dist/model.js";
import { resolveArrow, strokeHit } from "../dist/geometry.js";
import { createDemoAccounts, parseDemoAccounts } from "../dist/accounts.js";

const password = "Test-only-password-4711!";
const fixture = (id = "note-1") => ({
  id, kind: "sticky", x: 10, y: 20, w: 200, h: 160,
  text: "Gemeinsame Idee", color: "#fff0a6", version: 0
});

async function start(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "uniboard-test-"));
  let app = await createApplication({ ...options, dataDir, setupToken: "test-setup-token" });
  let url;
  const listen = async () => {
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    url = `http://127.0.0.1:${app.server.address().port}`;
  };
  await listen();
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return {
    dataDir,
    get url() { return url; },
    async restart(beforeStart) {
      await app.close();
      if (beforeStart) await beforeStart(dataDir);
      app = await createApplication({ ...options, dataDir });
      await listen();
    },
    async request(path, method = "GET", data, cookie = "", extra = {}) {
      const headers = { ...extra };
      if (cookie) headers.Cookie = cookie;
      if (data !== undefined) headers["Content-Type"] = "application/json";
      const response = await fetch(url + path, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
      const content = await response.text();
      return { status: response.status, headers: response.headers,
        cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "", body: content ? JSON.parse(content) : null };
    },
    async admin() {
      const result = await this.request("/api/setup", "POST", {
        token: "test-setup-token", username: "admin", password
      });
      assert.equal(result.status, 200);
      return result.cookie;
    }
  };
}

test("first setup, sessions, role boundaries and logout", async (t) => {
  const app = await start(t);
  assert.equal((await app.request("/api/boards")).status, 401);
  assert.equal((await app.request("/api/status")).body.setupRequired, true);
  assert.equal((await app.request("/api/setup", "POST", {
    token: "wrong", username: "admin", password
  })).status, 403);
  const admin = await app.admin();
  assert.equal((await app.request("/api/status")).body.setupRequired, false);
  assert.equal((await app.request("/api/setup", "POST", {
    token: "test-setup-token", username: "other", password
  })).status, 409);
  assert.equal((await app.request("/api/users", "POST", { username: "student", password }, admin)).status, 201);
  const login = await app.request("/api/login", "POST", { username: "student", password });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.admin, false);
  assert.match(login.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
  assert.equal((await app.request("/api/users", "POST", { username: "intruder", password }, login.cookie)).status, 403);
  assert.equal((await app.request("/api/login", "POST", { username: "student", password: "A-wrong-long-password" })).status, 401);
  assert.equal((await app.request("/api/logout", "POST", {}, login.cookie)).status, 200);
  assert.equal((await app.request("/api/me", "GET", undefined, login.cookie)).status, 401);
  const bytes = await readFile(join(app.dataDir, "uniboard.sqlite-wal"));
  assert.equal(bytes.includes(Buffer.from(password)), false);
});

test("successful logins and logouts never exhaust the login limit", async (t) => {
  const app = await start(t);
  await app.admin();
  for (let index = 0; index < 25; index++) {
    const login = await app.request("/api/login", "POST", { username: "admin", password });
    assert.equal(login.status, 200, `Login ${index + 1}`);
    assert.equal((await app.request("/api/logout", "POST", {}, login.cookie)).status, 200);
  }
});

test("failed logins are isolated by normalized username, expire and include remaining retry time", async (t) => {
  const app = await start(t);
  const cookie = await app.admin();
  assert.equal((await app.request("/api/users", "POST", { username: "student", password }, cookie)).status, 201);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  for (let index = 0; index < 20; index++) {
    assert.equal((await app.request("/api/login", "POST", {
      username: index % 2 ? "ADMIN" : "admin", password: "A-wrong-long-password"
    })).status, 401);
    if (index === 9) {
      assert.equal((await app.request("/api/login", "POST", { username: "admin", password })).status, 200);
    }
  }
  now += 60_000;
  const blocked = await app.request("/api/login", "POST", { username: "admin", password }, "", {
    "X-Forwarded-For": "203.0.113.1"
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("retry-after"), "840");
  assert.match(blocked.body.error, /840 Sekunden/);
  assert.equal((await app.request("/api/login", "POST", { username: "student", password })).status, 200);
  now += 840_000;
  assert.equal((await app.request("/api/login", "POST", { username: "admin", password })).status, 200);
});

test("parallel failed logins cannot bypass the twenty-attempt limit", async (t) => {
  const app = await start(t);
  await app.admin();
  const results = await Promise.all(Array.from({ length: 24 }, () =>
    app.request("/api/login", "POST", { username: "admin", password: "A-wrong-long-password" })));
  assert.equal(results.filter((result) => result.status === 401).length, 20);
  assert.equal(results.filter((result) => result.status === 429).length, 4);
});

test("twenty fixed demo logins and two roles recover after a fresh database", async (t) => {
  const names = Array.from({ length: 20 }, (_, index) => `person.${String(index + 1).padStart(2, "0")}`);
  const accounts = createDemoAccounts(names, names.slice(0, 2));
  const app = await start(t, {
    demoAccountsJson: JSON.stringify({ version: 1, accounts }), allowInsecureDemoAccounts: true
  });
  assert.equal((await app.request("/api/status")).body.setupRequired, false);
  assert.equal((await app.request("/api/status")).body.demoAccountsEnabled, true);
  let adminCookie;
  for (const [index, username] of names.entries()) {
    const login = await app.request("/api/login", "POST", { username, password: username });
    assert.equal(login.status, 200);
    assert.equal(login.body.user.admin, index < 2);
    if (index === 0) adminCookie = login.cookie;
    if (index === 2) {
      assert.equal((await app.request("/api/users", "POST", { username: "not.allowed", password }, login.cookie)).status, 403);
    }
  }
  assert.equal((await app.request("/api/users", "POST", { username: "extra.user", password }, adminCookie)).status, 201);
  assert.equal((await app.request("/api/users", "POST", { username: "short.user", password: "short.user" }, adminCookie)).status, 400);
  await app.restart();
  assert.equal((await app.request("/api/me", "GET", undefined, adminCookie)).status, 200);
  await app.restart(async (dataDir) => { await rm(join(dataDir, "uniboard.sqlite")); });
  assert.equal((await app.request("/api/status")).body.setupRequired, false);
  for (const [index, username] of names.entries()) {
    const login = await app.request("/api/login", "POST", { username, password: username });
    assert.equal(login.status, 200);
    assert.equal(login.body.user.admin, index < 2);
  }
});

test("changed demo configuration preserves IDs, resets listed roles and invalidates their sessions", async (t) => {
  const names = ["first.admin", "other.admin", "test.member"];
  const options = { demoAccountsJson: JSON.stringify({
    version: 1, accounts: createDemoAccounts(names, names.slice(0, 2))
  }), allowInsecureDemoAccounts: true };
  const app = await start(t, options);
  const login = await app.request("/api/login", "POST", { username: names[0], password: names[0] });
  options.demoAccountsJson = JSON.stringify({ version: 1, accounts: createDemoAccounts(names, names.slice(1)) });
  await app.restart();
  assert.equal((await app.request("/api/me", "GET", undefined, login.cookie)).status, 401);
  const again = await app.request("/api/login", "POST", { username: names[0], password: names[0] });
  assert.equal(again.status, 200);
  assert.equal(again.body.user.id, login.body.user.id);
  assert.equal(again.body.user.admin, false);
  const member = await app.request("/api/login", "POST", { username: names[2], password: names[2] });
  assert.equal(member.body.user.admin, true);
  assert.equal((await app.request("/api/login", "POST", { username: "unknown.name", password: "short" })).status, 400);
  assert.equal((await app.request("/accounts.js")).status, 404);
});

test("demo lists require explicit opt-in, valid hashes, unique names and exactly two administrators", async () => {
  const accounts = createDemoAccounts(["First.Admin", "other.admin", "test.member"], ["first.admin", "other.admin"]);
  const json = JSON.stringify({ version: 1, accounts });
  assert.deepEqual(parseDemoAccounts(json), accounts);
  assert.equal(accounts[0].username, "first.admin");
  assert.notEqual(accounts[0].salt, accounts[1].salt);
  await assert.rejects(createApplication({ demoAccountsJson: json }), /ausdrueckliche Freigabe/);
  await assert.rejects(createApplication({ allowInsecureDemoAccounts: true }), /ausdrueckliche Freigabe/);
  for (const invalid of ["not-json", "", JSON.stringify({ version: 2, accounts }),
    ...[
      accounts.slice(0, 1),
      [...accounts, accounts[0]],
      accounts.map((account) => ({ ...account, admin: false })),
      accounts.map((account) => ({ ...account, admin: true })),
      accounts.map((account, index) => index ? account : { ...account, password: account.username }),
      accounts.map((account, index) => index ? account : { ...account, passwordHash: "invalid" }),
      accounts.map((account, index) => index ? account : { ...account, salt: "" })
    ].map((value) => JSON.stringify({ version: 1, accounts: value }))]) {
    await assert.rejects(createApplication({ demoAccountsJson: invalid, allowInsecureDemoAccounts: true }));
  }
  assert.throws(() => createDemoAccounts(["same.name", "Same.Name"], ["same.name", "Same.Name"]));
});

test("HTTPS proxy origin supports setup, login and secure logout cookies", async (t) => {
  const origin = "https://uniboard-demo.onrender.com";
  const app = await start(t, { publicOrigin: origin });
  const headers = { Origin: origin, "Sec-Fetch-Site": "same-origin" };
  assert.equal((await app.request("/api/status")).status, 200);
  const setup = await app.request("/api/setup", "POST", {
    token: "test-setup-token", username: "admin", password
  }, "", headers);
  assert.equal(setup.status, 200);
  assert.match(setup.headers.get("set-cookie"), /; Secure/);
  const login = await app.request("/api/login", "POST", { username: "admin", password }, "", headers);
  assert.equal(login.status, 200);
  assert.match(login.headers.get("set-cookie"), /; Secure/);
  const created = await app.request("/api/boards", "POST", { name: "Render" }, login.cookie, headers);
  assert.equal(created.status, 201);
  assert.equal((await app.request("/api/boards", "POST", { name: "Foreign" }, login.cookie, {
    Origin: "https://foreign.example", "X-Forwarded-Host": "foreign.example", "X-Forwarded-Proto": "https"
  })).status, 403);
  assert.equal((await app.request("/api/boards", "POST", { name: "HTTP" }, login.cookie, {
    Origin: origin.replace("https:", "http:")
  })).status, 403);
  const logout = await app.request("/api/logout", "POST", {}, login.cookie, headers);
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get("set-cookie"), /Max-Age=0; Secure/);
  assert.equal((await app.request("/api/me", "GET", undefined, login.cookie)).status, 401);
});

test("public origin rejects insecure URLs, paths and credentials before opening a database", async () => {
  for (const publicOrigin of ["http://example.com", "https://example.com/path", "https://example.com/",
    "https://user:password@example.com", "https://example.com?query=1", "not-a-url", ""]) {
    await assert.rejects(createApplication({ publicOrigin }));
  }
});

test("local HTTP keeps same-origin writes working without trusting forwarded headers", async (t) => {
  const app = await start(t);
  const setup = await app.request("/api/setup", "POST", {
    token: "test-setup-token", username: "admin", password
  }, "", { Origin: app.url });
  assert.equal(setup.status, 200);
  assert.doesNotMatch(setup.headers.get("set-cookie"), /; Secure/);
  assert.equal((await app.request("/api/boards", "POST", { name: "Spoofed" }, setup.cookie, {
    Origin: "https://foreign.example", "X-Forwarded-Host": "foreign.example", "X-Forwarded-Proto": "https"
  })).status, 403);
});

test("board persistence, object conflicts, deletion and import atomicity", async (t) => {
  const app = await start(t);
  const cookie = await app.admin();
  const created = await app.request("/api/boards", "POST", { name: "Semesterprojekt" }, cookie);
  assert.equal(created.status, 201);
  const boardId = created.body.board.id;
  const path = `/api/boards/${boardId}`;
  const element = fixture();
  const added = await app.request(`${path}/elements`, "POST", element, cookie);
  assert.equal(added.status, 201);
  assert.equal(added.body.element.version, 1);
  const first = { ...added.body.element, x: 99 };
  const second = { ...added.body.element, text: "Veralteter Stand" };
  assert.equal((await app.request(`${path}/elements/${element.id}`, "PUT", first, cookie)).status, 200);
  assert.equal((await app.request(`${path}/elements/${element.id}`, "PUT", second, cookie)).status, 409);
  const before = (await app.request(path, "GET", undefined, cookie)).body;
  assert.equal(before.elements[0].x, 99);
  assert.equal(before.elements[0].text, element.text);
  await app.restart(async (dataDir) => {
    const legacy = new DatabaseSync(join(dataDir, "uniboard.sqlite"));
    legacy.exec("DROP TABLE comments; DROP TABLE timers; UPDATE meta SET value = '1' WHERE key = 'schema';");
    legacy.close();
  });
  const persisted = await app.request(path, "GET", undefined, cookie);
  assert.deepEqual(persisted.body.board, before.board);
  assert.deepEqual(persisted.body.elements, before.elements);
  const document = { format: "uniboard", version: 1, name: "Import", elements: before.elements };
  const imported = await app.request("/api/boards", "POST", { document }, cookie);
  assert.equal(imported.status, 201);
  assert.notEqual(imported.body.board.id, boardId);
  const invalid = { ...document, elements: [fixture(), { ...fixture("bad"), color: "javascript:alert(1)" }] };
  assert.equal((await app.request("/api/boards", "POST", { document: invalid }, cookie)).status, 400);
  assert.equal((await app.request("/api/boards", "GET", undefined, cookie)).body.boards.length, 2);
  assert.equal((await app.request(`${path}/elements/${element.id}`, "DELETE", { version: 1 }, cookie)).status, 409);
  assert.equal((await app.request(`${path}/elements/${element.id}`, "DELETE", { version: 2 }, cookie)).status, 200);
  assert.equal((await app.request(`${path}/elements/${element.id}`, "PUT", { ...first, version: 2 }, cookie)).status, 409);
  assert.deepEqual((await app.request(path, "GET", undefined, cookie)).body.elements, []);
});

test("live changes reach a second authenticated connection and logout closes it", async (t) => {
  const app = await start(t);
  const admin = await app.admin();
  await app.request("/api/users", "POST", { username: "student", password }, admin);
  const other = (await app.request("/api/login", "POST", { username: "student", password })).cookie;
  const controller = new AbortController();
  t.after(() => controller.abort());
  const response = await fetch(`${app.url}/api/events`, { headers: { Cookie: other }, signal: controller.signal });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  async function nextEvent() {
    const timeout = setTimeout(() => controller.abort(new Error("SSE timed out")), 3000);
    try {
      while (!buffer.includes("\n\n")) {
        const chunk = await reader.read();
        if (chunk.done) return null;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      const end = buffer.indexOf("\n\n");
      const result = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      return result;
    } finally { clearTimeout(timeout); }
  }
  assert.match(await nextEvent(), /event: sync/);
  const board = (await app.request("/api/boards", "POST", { name: "Live" }, admin)).body.board;
  assert.match(await nextEvent(), /"type":"boards"/);
  await app.request(`/api/boards/${board.id}/elements`, "POST", fixture(), admin);
  assert.match(await nextEvent(), /"type":"upsert".*"Gemeinsame Idee"/);
  assert.equal((await app.request("/api/logout", "POST", {}, other)).status, 200);
  assert.equal(await nextEvent(), null);
});

test("rejects foreign origins, malformed shapes and private file requests", async (t) => {
  const app = await start(t);
  const cookie = await app.admin();
  assert.equal((await app.request("/api/boards", "POST", { name: "Attack" }, cookie, { Origin: "https://foreign.example" })).status, 403);
  const board = (await app.request("/api/boards", "POST", { name: "Test" }, cookie)).body.board;
  for (const invalid of [{ ...fixture(), w: -10 }, { ...fixture(), x: null }, { ...fixture(), text: "x".repeat(2001) },
    { ...fixture(), kind: "script" }, { ...fixture(), id: "<script>" }, { ...fixture(), version: -1 }]) {
    assert.equal((await app.request(`/api/boards/${board.id}/elements`, "POST", invalid, cookie)).status, 400);
  }
  for (const privatePath of ["/server.js", "/data/uniboard.sqlite", "/package.json", "/src/server.ts"]) {
    assert.equal((await app.request(privatePath)).status, 404);
  }
  const home = await fetch(app.url);
  assert.match(home.headers.get("content-security-policy"), /connect-src 'self'/);
  assert.equal(home.headers.get("x-frame-options"), "DENY");
  assert.throws(() => parseImport({
    format: "uniboard", version: 1, name: "Duplicate", elements: [fixture(), fixture()]
  }), /Doppelte/);
  const big = await fetch(`${app.url}/api/login`, {
    method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "x".repeat(2 * 1024 * 1024) })
  });
  assert.equal(big.status, 413);
});

test("full-size exports remain importable, including escaped maximum-length text", async (t) => {
  const app = await start(t);
  const cookie = await app.admin();
  const document = { format: "uniboard", version: 1, name: "Grenzfall", elements: Array.from(
    { length: MAX_ELEMENTS }, (_, index) => ({ ...fixture(`max-${index}`), text: "\u0000".repeat(2000) })
  ) };
  assert.ok(Buffer.byteLength(JSON.stringify(document, null, 2)) < MAX_IMPORT_BYTES);
  const imported = await app.request("/api/boards", "POST", { document }, cookie);
  assert.equal(imported.status, 201);
  const loaded = (await app.request(`/api/boards/${imported.body.board.id}`, "GET", undefined, cookie)).body;
  assert.equal(loaded.elements.length, MAX_ELEMENTS);
  assert.equal(loaded.elements.at(-1).text, document.elements.at(-1).text);
  assert.equal((await app.request(`/api/boards/${loaded.board.id}/elements`, "POST", fixture("over-limit"), cookie)).status, 409);
});

test("atomic multi-object edits, anchored arrows, deletion and conflict-safe restoration", async (t) => {
  const app = await start(t), cookie = await app.admin();
  assert.equal((await fetch(app.url + "/whiteboard.js")).status, 200);
  const board = (await app.request("/api/boards", "POST", { name: "Werkzeuge" }, cookie)).body.board;
  const path = `/api/boards/${board.id}`;
  const left = { ...fixture("left"), groupId: "group-1" }, right = { ...fixture("right"), x: 410, groupId: "group-1" };
  const arrow = { ...fixture("arrow"), kind: "arrow", x: 210, y: 100, w: 200, h: 0, text: "",
    startBinding: { elementId: "left", side: "right" }, endBinding: { elementId: "right", side: "left" } };
  const stroke = { ...fixture("stroke"), kind: "stroke", w: 100, h: 1, color: "#123456", strokeWidth: 4, points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] };
  const frame = { ...fixture("frame"), kind: "frame", x: -50, y: -50, w: 800, h: 500, text: "Phase 1" };
  const created = await app.request(`${path}/changes`, "POST", { changes: [left, right, arrow, stroke, frame].map((element) => ({ id: element.id, expectedVersion: 0, element })) }, cookie);
  assert.equal(created.status, 200);
  assert.equal(created.body.updates.length, 5);
  const moved = await app.request(`${path}/changes`, "POST", { changes: [{
    id: left.id, expectedVersion: 1, element: { ...left, version: 1, x: 60 }
  }] }, cookie);
  assert.equal(moved.status, 200);
  const movedArrow = moved.body.updates.find((update) => update.id === "arrow");
  assert.equal(movedArrow.element.x, 260);
  assert.equal(movedArrow.element.w, 150);
  assert.equal(movedArrow.previous.x, 210);
  const stale = await app.request(`${path}/changes`, "POST", { changes: [
    { id: right.id, expectedVersion: 1, element: { ...right, version: 1, x: 900 } },
    { id: left.id, expectedVersion: 1, element: { ...left, version: 1, x: 800 } }
  ] }, cookie);
  assert.equal(stale.status, 409);
  assert.equal((await app.request(path, "GET", undefined, cookie)).body.elements.find((element) => element.id === "right").x, 410);
  const removed = await app.request(`${path}/changes`, "POST", { changes: [{ id: left.id, expectedVersion: 2, element: null }] }, cookie);
  assert.equal(removed.status, 200);
  const detached = removed.body.updates.find((update) => update.id === "arrow").element;
  assert.equal(detached.startBinding, undefined);
  assert.equal(detached.x, 260);
  const restored = await app.request(`${path}/changes`, "POST", { changes: removed.body.updates.map((update) => ({
    id: update.id, expectedVersion: update.version,
    element: update.previous ? { ...update.previous, version: update.version } : null
  })) }, cookie);
  assert.equal(restored.status, 200);
  const snapshot = (await app.request(path, "GET", undefined, cookie)).body;
  assert.equal(snapshot.elements.find((element) => element.id === "arrow").startBinding.elementId, "left");
  assert.equal(strokeHit(stroke, { x: 50, y: 21 }, 2), true);
  assert.equal(strokeHit(stroke, { x: 50, y: 40 }, 2), false);
  const resized = { ...stroke, w: 400, h: 100 };
  assert.equal(strokeHit(resized, { x: 350, y: 20 }, 2), true);
  const resolved = resolveArrow(arrow, new Map([[left.id, { ...left, x: 100 }], [right.id, right]]));
  assert.equal(resolved.x, 300);
  assert.equal(resolved.w, 110);
  assert.equal((await app.request(`${path}/changes`, "POST", { changes: [{
    id: "bad-stroke", expectedVersion: 0, element: { ...stroke, id: "bad-stroke", points: [{ x: -1, y: 0 }] }
  }] }, cookie)).status, 400);
});

test("embedded images and comments round-trip without external URLs or imported impersonation", async (t) => {
  const app = await start(t), cookie = await app.admin();
  const board = (await app.request("/api/boards", "POST", { name: "Bilder" }, cookie)).body.board;
  const path = `/api/boards/${board.id}`;
  const image = { ...fixture("image"), kind: "image", imageData: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0uUAAAAASUVORK5CYII=" };
  assert.equal((await app.request(`${path}/elements`, "POST", image, cookie)).status, 201);
  assert.equal((await app.request(`${path}/elements`, "POST", { ...image, id: "external", imageData: "https://external.example/picture.png" }, cookie)).status, 400);
  assert.equal((await app.request(`${path}/elements`, "POST", { ...image, id: "svg", imageData: "data:image/svg+xml,<svg/>" }, cookie)).status, 400);
  const comment = await app.request(`${path}/comments`, "POST", { elementId: "image", text: "Bitte diskutieren", author: "Fake" }, cookie);
  assert.equal(comment.status, 201);
  assert.equal(comment.body.comment.author, "admin");
  await app.request("/api/users", "POST", { username: "student", password }, cookie);
  const student = (await app.request("/api/login", "POST", { username: "student", password })).cookie;
  assert.equal((await app.request(`${path}/comments/${comment.body.comment.id}`, "DELETE", {}, student)).status, 403);
  assert.equal((await app.request(`${path}/comments`, "POST", { elementId: "missing", text: "Nicht erlaubt" }, student)).status, 404);
  const snapshot = (await app.request(path, "GET", undefined, cookie)).body;
  const imported = await app.request("/api/boards", "POST", { document: {
    format: "uniboard", version: 2, name: "Kopie", elements: snapshot.elements, comments: snapshot.comments
  } }, cookie);
  assert.equal(imported.status, 201);
  const copy = (await app.request(`/api/boards/${imported.body.board.id}`, "GET", undefined, cookie)).body;
  assert.equal(copy.elements[0].imageData, image.imageData);
  assert.equal(copy.comments[0].imported, true);
  assert.equal(copy.comments[0].userId, "");
  assert.equal((await app.request(`${path}/comments/${comment.body.comment.id}`, "DELETE", {}, cookie)).status, 200);
});

test("locked objects reject edits and deletes atomically until explicitly unlocked", async (t) => {
  const app = await start(t), cookie = await app.admin();
  const board = (await app.request("/api/boards", "POST", { name: "Sperren" }, cookie)).body.board;
  const path = `/api/boards/${board.id}`;
  const locked = { ...fixture("locked"), locked: true, zIndex: 12 }, other = fixture("other");
  assert.equal((await app.request(`${path}/changes`, "POST", { changes: [locked, other].map((element) =>
    ({ id: element.id, expectedVersion: 0, element })) }, cookie)).status, 200);
  for (const element of [null, { ...locked, version: 1, text: "Verboten" },
    { ...locked, version: 1, locked: false, x: 900 }]) {
    const result = await app.request(`${path}/changes`, "POST", { changes: [
      { id: other.id, expectedVersion: 1, element: { ...other, version: 1, text: "Nicht teilweise speichern" } },
      { id: locked.id, expectedVersion: 1, element }
    ] }, cookie);
    assert.equal(result.status, 409);
    assert.match(result.body.error, /entsperren/);
  }
  assert.equal((await app.request(`${path}/elements/locked`, "DELETE", { version: 1 }, cookie)).status, 409);
  assert.equal((await app.request(`${path}/elements/locked`, "PUT", { ...locked, version: 1, color: "#123456" }, cookie)).status, 409);
  const unchanged = (await app.request(path, "GET", undefined, cookie)).body.elements;
  assert.equal(unchanged.find((element) => element.id === "other").text, other.text);
  const unlock = await app.request(`${path}/changes`, "POST", { changes: [
    { id: locked.id, expectedVersion: 1, element: { ...locked, version: 1, locked: false } }
  ] }, cookie);
  assert.equal(unlock.status, 200);
  const unlocked = unlock.body.updates[0].element;
  assert.equal(unlocked.locked, undefined);
  assert.equal((await app.request(`${path}/elements/locked`, "PUT", { ...unlocked, text: "Jetzt bearbeitbar" }, cookie)).status, 200);
  await app.restart();
  const persisted = (await app.request(path, "GET", undefined, cookie)).body.elements.find((element) => element.id === "locked");
  assert.equal(persisted.text, "Jetzt bearbeitbar");
  assert.equal(persisted.zIndex, 12);
});

test("layer ordering and locks round-trip through imports, including frames", () => {
  const frame = { ...fixture("frame"), kind: "frame", zIndex: 100 };
  const back = { ...fixture("back"), zIndex: -5 }, front = { ...fixture("front"), zIndex: 5, locked: true };
  const normal = fixture("normal");
  const parsed = parseImport({ format: "uniboard", version: 2, name: "Ebenen", elements: [front, normal, frame, back] });
  assert.deepEqual(orderedElements(parsed.elements).map((element) => element.id), ["back", "normal", "front", "frame"]);
  assert.equal(parsed.elements[0].locked, true);
  for (const invalid of [{ locked: "true" }, { zIndex: Infinity }, { zIndex: 1.5 }, { zIndex: 1_000_000_001 }]) {
    assert.throws(() => parseElement({ ...normal, ...invalid }));
  }
  assert.equal(parseImport({ format: "uniboard", version: 1, name: "Alt", elements: [normal] }).elements[0].locked, undefined);
});

test("text formats, nested groups, note ink and presentation frames persist atomically", async (t) => {
  const app = await start(t), cookie = await app.admin();
  const created = await app.request("/api/boards", "POST", { name: "Professor" }, cookie);
  const path = `/api/boards/${created.body.board.id}`;
  const note = { ...fixture("note"), zIndex: 3, groupId: "outer", groupPath: ["outer", "inner"],
    fontSize: 24, bold: true, textStyles: [{ start: 0, end: 4, italic: true, fontSize: 28 }] };
  const ink = { ...fixture("ink"), kind: "stroke", parentId: "note", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }], zIndex: 4 };
  const slide = { ...fixture("slide"), kind: "presentation", w: 640, h: 360, slideNumber: 2 };
  const result = await app.request(`${path}/changes`, "POST", { changes: [note, ink, slide].map((element) =>
    ({ id: element.id, expectedVersion: 0, element })) }, cookie);
  assert.equal(result.status, 200);
  await app.restart();
  const login = await app.request("/api/login", "POST", { username: "admin", password });
  const snapshot = (await app.request(path, "GET", undefined, login.cookie)).body;
  assert.deepEqual(snapshot.elements.find((element) => element.id === "note").textStyles, note.textStyles);
  assert.deepEqual(snapshot.elements.find((element) => element.id === "note").groupPath, note.groupPath);
  assert.equal(snapshot.elements.find((element) => element.id === "ink").parentId, "note");
  assert.equal(snapshot.elements.find((element) => element.id === "slide").slideNumber, 2);
  const deleted = await app.request(`${path}/changes`, "POST", { changes: [{ id: "note", expectedVersion: 1, element: null }] }, login.cookie);
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.updates.find((update) => update.id === "ink").element.parentId, undefined);
});

test("shared timer persists and authenticated cursor presence disappears on logout", async (t) => {
  const app = await start(t), cookie = await app.admin();
  const board = (await app.request("/api/boards", "POST", { name: "Workshop" }, cookie)).body.board, path = `/api/boards/${board.id}`;
  const started = await app.request(`${path}/timer`, "POST", { action: "reset", durationSeconds: 30, version: 0 }, cookie);
  assert.equal(started.status, 200);
  const running = await app.request(`${path}/timer`, "POST", { action: "start", durationSeconds: 30, version: 1 }, cookie);
  assert.equal(running.status, 200);
  assert.ok(Math.abs(running.body.timer.endsAt - Date.now() - 30000) < 2000);
  assert.equal((await app.request(`${path}/timer`, "POST", { action: "pause", durationSeconds: 30, version: 1 }, cookie)).status, 409);
  const paused = await app.request(`${path}/timer`, "POST", { action: "pause", durationSeconds: 30, version: 2 }, cookie);
  assert.equal(paused.body.timer.endsAt, null);
  assert.ok(paused.body.timer.remainingMs > 0 && paused.body.timer.remainingMs <= 30000);
  await app.restart();
  assert.deepEqual((await app.request(path, "GET", undefined, cookie)).body.timer, paused.body.timer);
  assert.equal((await app.request(`${path}/presence`, "POST", { clientId: "browser1", x: 20, y: 40, username: "Fake" }, cookie)).status, 200);
  const snapshot = (await app.request(path, "GET", undefined, cookie)).body;
  assert.equal(snapshot.presences[0].username, "admin");
  assert.equal(snapshot.presences[0].x, 20);
  assert.equal((await app.request(`${path}/presence`, "POST", { clientId: "browser1", x: null, y: 40 }, cookie)).status, 400);
  await app.request("/api/logout", "POST", {}, cookie);
  const fresh = (await app.request("/api/login", "POST", { username: "admin", password })).cookie;
  assert.equal((await app.request(path, "GET", undefined, fresh)).body.presences.length, 0);
});
