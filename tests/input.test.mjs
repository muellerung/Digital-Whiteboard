import { test } from "node:test";
import assert from "node:assert/strict";
import { BoardInput, transformView } from "../dist/input.js";

const finger = (id, x = 100, y = 100) => ({ id, type: "touch", x, y, width: 10, height: 10 });
const pen = (id = 9) => ({ ...finger(id), type: "pen", width: 1, height: 1 });

test("pinch and pan keep the world point under the moving midpoint, including zoom limits", () => {
  const start = { x: -40, y: 30, zoom: 1 };
  const first = { x: 100, y: 100 }, second = { x: 200, y: 100 };
  assert.deepEqual(transformView(start, first, second, { x: 150, y: 140 }, { x: 250, y: 140 }),
    { x: -90, y: -10, zoom: 1 });
  const next = transformView(start, first, second, { x: 100, y: 120 }, { x: 300, y: 120 });
  assert.deepEqual(next, { x: 10, y: 70, zoom: 2 });
  for (const span of [0, 100000]) {
    const transformed = transformView(start, first, second, { x: 0, y: 0 }, { x: span, y: 0 });
    assert.ok(transformed.zoom >= .15 && transformed.zoom <= 3);
    assert.equal(transformed.x + span / 2 / transformed.zoom, start.x + 150);
    assert.equal(transformed.y, start.y + 100);
  }
});

test("multi-touch remains navigation until all accepted contacts lift", () => {
  const input = new BoardInput();
  assert.equal(input.begin(finger(1), 0), true);
  assert.equal(input.navigating, false);
  assert.equal(input.begin(finger(2, 200), 10), true);
  assert.equal(input.navigating, true);
  input.end(2, 20);
  assert.equal(input.navigating, true);
  assert.equal(input.move(finger(1, 150), 30), true);
  input.end(1, 40);
  assert.equal(input.navigating, false);
  assert.equal(input.begin(finger(3), 50), true);
});

test("pen preempts fingers and suppresses palms through pen-up until they lift", () => {
  const input = new BoardInput();
  input.begin(finger(1), 0);
  input.begin(finger(2), 5);
  assert.equal(input.begin(pen(), 10), true);
  assert.equal(input.touches.size, 0);
  assert.equal(input.navigating, false);
  assert.equal(input.begin(finger(3), 20), false);
  input.end(9, 100);
  assert.equal(input.move(finger(1), 1000), false);
  assert.equal(input.move(finger(3), 1000), false);
  assert.equal(input.begin(finger(4), 200), false);
  for (const id of [1, 2, 3, 4]) input.end(id, 1000);
  assert.equal(input.begin(finger(5), 1100), true);
  assert.equal(input.penUsed, true);
});

test("pen hover and large contacts suppress touch without accepting phantom moves", () => {
  const input = new BoardInput();
  assert.equal(input.begin({ ...finger(1), width: 55 }, 0), false);
  assert.equal(input.begin(finger(2), 10), true);
  assert.equal(input.move({ ...finger(2), height: 50 }, 20), false);
  assert.equal(input.touches.size, 0);
  assert.equal(input.move(pen(), 100), false);
  assert.equal(input.begin(finger(3), 200), false);
  assert.equal(input.move(finger(4), 600), false);
  input.clear();
  assert.equal(input.navigating, false);
  assert.equal(input.begin(finger(4), 700), true);
});
