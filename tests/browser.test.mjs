import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createApplication } from "../dist/server.js";

const playwright = process.env.UNIBOARD_PLAYWRIGHT
  ? await import(pathToFileURL(process.env.UNIBOARD_PLAYWRIGHT).href) : null;

test("WebKit: compact board chrome keeps primary and secondary controls reachable",
  { skip: !playwright && "Set UNIBOARD_PLAYWRIGHT to an installed Playwright index.mjs.", timeout: 90000 }, async (t) => {
    const dataDir = await mkdtemp(join(tmpdir(), "uniboard-chrome-"));
    const app = await createApplication({ dataDir, setupToken: "browser-test-only" });
    t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const browser = await playwright.webkit.launch();
    t.after(() => browser.close());
    for (const mobile of [false, true]) {
      const context = await browser.newContext(mobile
        ? { ...playwright.devices["iPhone 13"] }
        : { viewport: { width: 1305, height: 760 } });
      const errors = [];
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      const login = await context.request.post(`${base}/api/${mobile ? "login" : "setup"}`, {
        data: { token: "browser-test-only", username: "test-admin", password: "Test-only-password-4711!" }
      });
      assert.equal(login.status(), 200);
      if (!mobile) {
        const created = await context.request.post(`${base}/api/boards`, { data: { name: "Kompaktes Board" } });
        assert.equal(created.status(), 201);
        const { board } = await created.json();
        assert.equal((await context.request.post(`${base}/api/boards/${board.id}/elements`, {
          data: { id: "inspector-note", kind: "sticky", x: 0, y: 0, w: 200, h: 160,
            text: "Eigenschaften testen", color: "#fff0a6", version: 0 }
        })).status(), 201);
      }
      await page.goto(base);
      await page.locator("#canvas").waitFor({ state: "visible" });
      const header = await page.locator(".topbar").boundingBox();
      const area = await page.locator("#canvas-area").boundingBox();
      const toolbar = await page.locator("#toolbar").boundingBox();
      assert.equal(header.height, mobile ? 44 : 36);
      assert.equal(area.x, 0);
      assert.equal(area.width, page.viewportSize().width);
      assert.ok(toolbar.width <= (mobile ? 54 : 42));
      assert.equal(await page.locator("#project-sidebar").isVisible(), false);
      assert.equal(await page.locator("#extra-tools").isVisible(), false);
      for (const [name, tool] of [["Rahmen", "frame"], ["Ellipse", "ellipse"], ["Punktradierer", "point-eraser"],
        ["Präsentationsrahmen", "presentation"], ["Polygonauswahl", "lasso"]]) {
        await page.getByRole("button", { name: "Weitere Werkzeuge", exact: true }).click();
        await page.getByRole("button", { name, exact: true }).click();
        assert.equal(await page.locator(`#extra-tools [data-tool="${tool}"]`).getAttribute("aria-pressed"), "true");
        assert.equal(await page.locator("#extra-tools").isVisible(), false);
      }
      await page.getByRole("button", { name: "Stift", exact: true }).click();
      assert.equal(await page.locator("#canvas").getAttribute("data-tool"), "stroke");
      const options = await page.locator("#drawing-options").boundingBox();
      assert.ok(options.x >= toolbar.x + toolbar.width, "Ink options must not cover the primary tool rail");
      await page.getByRole("button", { name: "Eigenschaften", exact: true }).click();
      assert.equal(await page.locator("#inspector").isVisible(), true, "No selection still explains the properties panel");
      assert.match(await page.locator("#inspector-hint").textContent(), /Wähle ein Objekt/);
      await page.getByRole("button", { name: "Auswählen", exact: true }).click();
      await page.locator("#fit-view").click();
      await page.locator('#elements [data-id="inspector-note"]').click();
      assert.equal(await page.locator("#element-text").isVisible(), true, "Notes must support the explicit properties editor");
      await page.locator("#element-text").fill(mobile ? "Mobil geändert" : "Desktop geändert");
      await page.locator("#apply-text").click();
      await page.waitForFunction(() => document.querySelector("#saving").textContent === "Auf eurem Server gespeichert");
      await page.locator("#object-comment").click();
      assert.equal(await page.locator("#comment-text").isVisible(), true);
      assert.equal(await page.locator("#note-comments").isVisible(), false, "Comments must use the open inspector");
      await page.getByRole("button", { name: "Eigenschaften", exact: true }).click();
      assert.equal(await page.locator("#inspector").isVisible(), false);

      const assertCompanionVisible = async (selector, horizontal) => {
        const bounds = await page.locator(selector).boundingBox();
        const rail = await page.locator("#toolbar").boundingBox();
        for (const box of [bounds, rail]) {
          assert.ok(box.x >= area.x && box.y >= area.y);
          assert.ok(box.x + box.width <= area.x + area.width + 1);
          assert.ok(box.y + box.height <= area.y + area.height + 1);
        }
        assert.ok(horizontal ? bounds.y >= rail.y + rail.height : bounds.x >= rail.x + rail.width,
          "Toolbar and companion must stay fully visible without overlapping");
      };
      await page.getByRole("button", { name: "Werkzeugleiste einstellen", exact: true }).click();
      await assertCompanionVisible("#toolbar-settings", false);
      await page.locator("#quick-rectangle").uncheck();
      await page.locator("#quick-ellipse").check();
      await page.locator("#quick-undo").uncheck();
      await page.getByRole("button", { name: "Einstellungen schließen", exact: true }).click();
      assert.equal(await page.locator('#quick-tools [data-tool="ellipse"]').isVisible(), true);
      assert.equal(await page.locator('#quick-tools [data-tool="rectangle"]').count(), 0);
      assert.equal(await page.locator("#quick-tools #undo").count(), 0);
      await page.getByRole("button", { name: "Weitere Werkzeuge", exact: true }).click();
      await page.getByRole("button", { name: "Rechteck", exact: true }).click();
      assert.equal(await page.locator("#canvas").getAttribute("data-tool"), "rectangle");
      await page.getByRole("button", { name: "Horizontal ausrichten", exact: true }).click();
      assert.equal(await page.locator("#toolbar").getAttribute("aria-orientation"), "horizontal");
      await page.reload();
      await page.locator("#canvas").waitFor({ state: "visible" });
      assert.equal(await page.locator("#toolbar").getAttribute("aria-orientation"), "horizontal");
      assert.equal(await page.locator('#quick-tools [data-tool="ellipse"]').isVisible(), true);
      assert.equal(await page.locator('#quick-tools [data-tool="rectangle"]').count(), 0);
      const dockToolbar = async () => {
        const grip = await page.locator("#toolbar-grip").boundingBox();
        await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
        await page.mouse.down();
        await page.mouse.move(area.x + area.width - 2, area.y + area.height - 2, { steps: 5 });
        await page.mouse.up();
        return page.locator("#toolbar").boundingBox();
      };
      const horizontalDock = await dockToolbar();
      await page.getByRole("button", { name: "Weitere Werkzeuge", exact: true }).click();
      await assertCompanionVisible("#extra-tools", true);
      assert.ok((await page.locator("#toolbar").boundingBox()).y < horizontalDock.y, "Bottom-docked rail moves up for its menu");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Vertikal ausrichten", exact: true }).click();
      const verticalDock = await dockToolbar();
      await page.getByRole("button", { name: "Werkzeugleiste einstellen", exact: true }).click();
      await assertCompanionVisible("#toolbar-settings", false);
      assert.ok((await page.locator("#toolbar").boundingBox()).x < verticalDock.x, "Right-docked rail moves left for settings");
      for (const checkbox of await page.locator("#toolbar-choices input").all()) await checkbox.uncheck();
      await page.getByRole("button", { name: "Einstellungen schließen", exact: true }).click();
      assert.equal(await page.locator("#quick-tools button").count(), 0);
      await page.getByRole("button", { name: "Weitere Werkzeuge", exact: true }).click();
      await page.getByRole("button", { name: "Stift", exact: true }).click();
      await assertCompanionVisible("#drawing-options", false);
      await page.getByRole("button", { name: "Werkzeugleiste einstellen", exact: true }).click();
      for (const checkbox of await page.locator("#toolbar-choices input").all()) await checkbox.check();
      await page.getByRole("button", { name: "Einstellungen schließen", exact: true }).click();
      assert.equal(await page.locator("#more-tools").isDisabled(), true);
      await page.getByRole("button", { name: "Horizontal ausrichten", exact: true }).click();
      await page.getByRole("button", { name: "Stift", exact: true }).click();
      await assertCompanionVisible("#drawing-options", true);
      await page.getByRole("button", { name: "Werkzeugleiste einstellen", exact: true }).click();
      await page.locator("#toolbar-reset").click();
      await page.getByRole("button", { name: "Einstellungen schließen", exact: true }).click();
      assert.equal(await page.locator('#quick-tools [data-tool="rectangle"]').isVisible(), true);
      await page.locator("#toolbar-grip").dblclick();
      await page.getByRole("button", { name: "Weitere Werkzeuge", exact: true }).click();
      await assertCompanionVisible("#extra-tools", false);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Projekte", exact: true }).click();
      assert.equal(await page.locator("#toggle-sidebar").getAttribute("aria-expanded"), "true");
      assert.equal((await page.locator("#canvas-area").boundingBox()).width, area.width);
      await page.locator("#import-button").waitFor({ state: "visible" });
      await page.locator("summary").filter({ hasText: "Workshop-Timer" }).click();
      assert.equal(await page.locator("#timer-start").isVisible(), true);
      await page.getByRole("button", { name: "Projekte", exact: true }).click();
      await page.getByRole("button", { name: "Weitere Optionen", exact: true }).click();
      await page.locator("#help-button").click();
      assert.equal(await page.locator("#help-dialog").isVisible(), true);
      assert.equal(await page.locator("#workspace-menu").isVisible(), false);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Weitere Optionen", exact: true }).click();
      await page.locator("#logout").click();
      await page.locator("#auth").waitFor({ state: "visible" });
      assert.deepEqual(errors, []);
      await context.close();
    }
  });

test("WebKit: continuous ink during delayed saves, touch transitions and recoverable failures",
  { skip: !playwright && "Set UNIBOARD_PLAYWRIGHT to an installed Playwright index.mjs.", timeout: 60000 }, async (t) => {
    const dataDir = await mkdtemp(join(tmpdir(), "uniboard-webkit-"));
    const app = await createApplication({ dataDir, setupToken: "browser-test-only" });
    t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const browser = await playwright.webkit.launch();
    t.after(() => browser.close());
    const context = await browser.newContext({ ...playwright.devices["iPad Pro 11"] });
    const errors = [];
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    const account = await context.request.post(`${base}/api/setup`, {
      data: { token: "browser-test-only", username: "test-admin", password: "Test-only-password-4711!" }
    });
    assert.equal(account.status(), 200);
    const created = await context.request.post(`${base}/api/boards`, { data: { name: "Handschrift" } });
    const { board } = await created.json();
    const path = `/api/boards/${board.id}`;
    const frame = { id: "frame", kind: "frame", x: 0, y: 0, w: 1000, h: 700,
      text: "Vorlesung", color: "#ffffff", version: 0 };
    assert.equal((await context.request.post(`${base}${path}/changes`, {
      data: { changes: [{ id: frame.id, expectedVersion: 0, element: frame }] }
    })).status(), 200);
    await page.goto(base);
    await page.locator("#canvas").waitFor({ state: "visible" });
    const assertNeutralCanvas = async () => {
      assert.equal(await page.locator("#canvas").getAttribute("aria-pressed"), null);
      assert.equal(await page.locator("#canvas").evaluate((node) => getComputedStyle(node).backgroundColor), "rgba(0, 0, 0, 0)");
    };
    await assertNeutralCanvas();
    if (await page.locator("#project-sidebar").isVisible()) {
      await page.getByRole("button", { name: "Projekte", exact: true }).click();
    }
    await page.getByRole("button", { name: "Stift", exact: true }).click();
    await assertNeutralCanvas();
    const canvas = await page.locator("#canvas").boundingBox();
    const stroke = async (index) => {
      await page.mouse.move(canvas.x + 180 + index * 35, canvas.y + 400);
      await page.mouse.down();
      await page.mouse.move(canvas.x + 205 + index * 35, canvas.y + 430, { steps: 4 });
      await page.mouse.up();
    };
    const settled = () => page.waitForFunction(() =>
      document.querySelector("#saving").textContent === "Auf eurem Server gespeichert");
    const savedStrokes = async () => {
      const snapshot = await (await context.request.get(`${base}${path}`)).json();
      return snapshot.elements.filter((element) => element.kind === "stroke");
    };

    let release, first = true;
    const gate = new Promise((resolve) => { release = resolve; });
    t.after(() => release());
    let arrived;
    const firstRequest = new Promise((resolve) => { arrived = resolve; });
    await page.route("**/changes", async (route) => {
      if (first) { first = false; arrived(); await gate; }
      await route.continue();
    });
    await page.mouse.move(canvas.x + 180, canvas.y + 400);
    await page.mouse.down();
    const frameNode = await page.locator('#elements [data-id="frame"]').elementHandle();
    await page.mouse.move(canvas.x + 205, canvas.y + 430, { steps: 4 });
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.equal(await frameNode.evaluate((node) => node.isConnected), true, "Ink movement must not replace the scene");
    assert.ok(await page.locator("#ink-preview").getAttribute("d"));
    await page.mouse.up();
    await firstRequest;
    for (let index = 1; index < 5; index++) await stroke(index);
    assert.equal(await page.locator("#elements > g").count(), 6, "All five unsaved strokes must stay visible");
    assert.equal((await savedStrokes()).length, 0, "The request is still blocked");

    const before = (await page.locator("#canvas").getAttribute("viewBox")).split(" ").map(Number);
    await page.evaluate(() => {
      const canvas = document.querySelector("#canvas"), rect = canvas.getBoundingClientRect();
      const capture = canvas.setPointerCapture;
      canvas.setPointerCapture = () => {};
      const send = (type, id, pointerType, x, y) => canvas.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: id, pointerType,
        clientX: rect.left + x, clientY: rect.top + y, width: 70, height: 60,
        button: 0, buttons: type === "pointermove" && pointerType === "pen" ? 0 : 1
      }));
      try {
        send("pointermove", 100, "pen", 200, 400);
        send("pointerdown", 101, "touch", 200, 500);
        send("pointermove", 100, "pen", 200, 400);
        send("pointerdown", 102, "touch", 300, 500);
        send("pointermove", 101, "touch", 150, 540);
        send("pointermove", 102, "touch", 350, 540);
        send("pointerup", 101, "touch", 150, 540);
        send("pointerup", 102, "touch", 350, 540);
      } finally { canvas.setPointerCapture = capture; }
    });
    await page.evaluate(() => new Promise(requestAnimationFrame));
    const after = (await page.locator("#canvas").getAttribute("viewBox")).split(" ").map(Number);
    assert.ok(Math.abs(after[2] - before[2] / 2) < .001, "Wide fingers and Pencil hover must not veto pinch");
    assert.ok(Math.abs(after[1] - (before[1] + 230 * before[2] / canvas.width)) < .001, "Pinch must track its moving midpoint");
    release();
    await settled();
    assert.equal((await savedStrokes()).length, 5);
    await page.getByRole("button", { name: "Rückgängig", exact: true }).click();
    await settled();
    assert.equal((await savedStrokes()).length, 4, "Undo still removes only one stroke after a batched save");

    await page.unroute("**/changes");
    await page.route("**/changes", (route) => route.abort("failed"));
    await stroke(5);
    await page.locator("#ink-retry").waitFor({ state: "visible" });
    assert.equal(await page.locator("#elements > g").count(), 6, "Failed ink must remain on the board");
    await stroke(6);
    assert.match(await page.locator("#saving").textContent(), /2 Strich/);
    const download = page.waitForEvent("download");
    await page.locator("#ink-backup").click();
    const document = JSON.parse(await readFile(await (await download).path(), "utf8"));
    assert.equal(document.elements.length, 2);
    assert.equal(document.format, "uniboard");
    await page.unroute("**/changes");
    await page.locator("#ink-retry").click();
    await settled();
    assert.equal((await savedStrokes()).length, 6);

    await page.route("**/changes", async (route) => {
      await route.fetch();
      await route.abort("failed");
    });
    await stroke(7);
    await page.locator("#ink-retry").waitFor({ state: "visible" });
    await page.unroute("**/changes");
    await page.locator("#ink-retry").click();
    await settled();
    assert.equal((await savedStrokes()).length, 7, "A lost response must not duplicate already saved ink");
    const touchPage = await context.newPage();
    touchPage.on("pageerror", (error) => errors.push(error.message));
    await touchPage.goto(base);
    await touchPage.locator("#canvas").waitFor({ state: "visible" });
    if (await touchPage.locator("#project-sidebar").isVisible()) {
      await touchPage.getByRole("button", { name: "Projekte", exact: true }).click();
    }
    await touchPage.getByRole("button", { name: "Stift", exact: true }).click();
    const touchCanvas = await touchPage.locator("#canvas").boundingBox();
    for (let index = 0; index < 2; index++) {
      await touchPage.touchscreen.tap(touchCanvas.x + 200 + index * 30, touchCanvas.y + 500);
      await touchPage.waitForFunction(() => document.querySelector("#saving").textContent === "Auf eurem Server gespeichert");
    }
    assert.equal((await savedStrokes()).length, 9, "Native WebKit touches must still reach pointer-up despite touch-default prevention");
    const pen = (type, x, y) => touchPage.locator("#canvas").evaluate((canvas, { type, x, y }) => {
      const rect = canvas.getBoundingClientRect(), capture = canvas.setPointerCapture;
      canvas.setPointerCapture = () => {};
      try {
        canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 700, pointerType: "pen",
          clientX: rect.left + x, clientY: rect.top + y, button: 0, buttons: type === "pointerup" ? 0 : 1 }));
      } finally { canvas.setPointerCapture = capture; }
    }, { type, x, y });
    const penLine = async () => {
      await pen("pointerdown", 200, 600);
      await pen("pointermove", 240, 601);
      await pen("pointermove", 280, 599);
      await pen("pointermove", 320, 600);
    };
    const straightPreview = () => touchPage.waitForFunction(() =>
      (document.querySelector("#ink-preview").getAttribute("d")?.match(/L/g) ?? []).length === 1);
    await penLine();
    await touchPage.waitForTimeout(300);
    assert.ok((await touchPage.locator("#ink-preview").getAttribute("d")).match(/L/g).length > 1, "A short pause must remain freehand");
    await straightPreview();
    await pen("pointermove", 322, 600.5);
    await pen("pointerup", 322, 600.5);
    await touchPage.waitForFunction(() => document.querySelector("#saving").textContent === "Auf eurem Server gespeichert");
    const held = (await savedStrokes()).filter((stroke) => stroke.points.length === 2);
    assert.equal(held.length, 1, "Holding a pen at the endpoint saves one straight stroke");
    assert.equal(held[0].points[0].y, held[0].points[1].y, "Hold jitter must not change the chosen endpoints");
    await touchPage.getByRole("button", { name: "Rückgängig", exact: true }).click();
    await touchPage.waitForFunction(() => document.querySelector("#saving").textContent === "Auf eurem Server gespeichert");
    assert.equal((await savedStrokes()).length, 9);
    await penLine();
    await straightPreview();
    await pen("pointermove", 340, 660);
    await touchPage.evaluate(() => new Promise(requestAnimationFrame));
    assert.ok((await touchPage.locator("#ink-preview").getAttribute("d")).match(/L/g).length > 1, "Continuing the stroke restores freehand");
    await pen("pointerup", 340, 660);
    await touchPage.waitForFunction(() => document.querySelector("#saving").textContent === "Auf eurem Server gespeichert");
    assert.equal((await savedStrokes()).length, 10);
    await penLine();
    await pen("pointercancel", 320, 600);
    await touchPage.waitForTimeout(750);
    assert.equal(await touchPage.locator("#ink-preview").getAttribute("d"), null);
    assert.equal((await savedStrokes()).length, 10, "Cancelled holds must not create strokes");
    assert.deepEqual(errors, []);
  });
