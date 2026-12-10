import { test } from "node:test";
import assert from "node:assert/strict";
import { parseElement, parseImport } from "../dist/model.js";
import { editedText, eraseStroke, movesWith, normalizeStroke, polygonContains, regroup } from "../dist/whiteboard.js";

const element = (id, kind, zIndex = 0) => ({ id, kind, x: 0, y: 0, w: 200, h: 100, text: "Hallo Welt", color: "#fff0a6", version: 0, zIndex });

test("frames carry only content above them; slides never carry or belong to content", () => {
  const frame = { ...element("frame", "frame", 2), w: 500, h: 500 };
  const behind = element("behind", "text", 1), above = element("above", "text", 3);
  const slide = element("slide", "presentation", 4);
  const map = new Map([frame, behind, above, slide].map((item) => [item.id, item]));
  assert.equal(movesWith(frame, behind, map), false);
  assert.equal(movesWith(frame, above, map), true);
  assert.equal(movesWith({ ...frame, x: 100 }, above, map), false);
  assert.equal(movesWith(frame, slide, map), false);
  assert.equal(movesWith(slide, above, map), false);
  const ink = { ...element("ink", "stroke", 5), parentId: behind.id };
  assert.equal(movesWith(behind, ink, map), true);
  assert.equal(movesWith(frame, ink, map), false, "Ink belonging to a note behind the frame must not be taken separately");
});

test("ungroup restores two inner groups instead of five independent elements", () => {
  const notes = Array.from({ length: 5 }, (_, i) => regroup(element(`note${i}`, "sticky"), i < 2 ? "two" : "three"));
  const outer = notes.map((note) => parseElement(regroup(note, "five")));
  assert.deepEqual(outer.map((note) => note.groupPath), [["five", "two"], ["five", "two"], ["five", "three"], ["five", "three"], ["five", "three"]]);
  assert.deepEqual(outer.map((note) => regroup(note, null).groupId), ["two", "two", "three", "three", "three"]);
  assert.equal(regroup(regroup(outer[0], null), null).groupId, undefined);
  assert.equal(regroup({ ...notes[0], groupPath: undefined }, "legacy").groupPath[1], "two");
});

test("point eraser splits a sparse stroke at exact circle crossings", () => {
  const stroke = { ...element("ink", "stroke"), w: 100, h: 1, strokeWidth: 2, parentId: "note", points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] };
  const pieces = eraseStroke(stroke, { x: 50, y: 0 }, 9);
  assert.equal(pieces.length, 2);
  assert.deepEqual(pieces, [[{ x: 0, y: 0 }, { x: 40, y: 0 }], [{ x: 60, y: 0 }, { x: 100, y: 0 }]]);
  for (const [i, points] of pieces.entries()) {
    const fragment = parseElement(normalizeStroke({ ...stroke, id: `piece${i}` }, points));
    assert.equal(fragment.parentId, "note");
    assert.ok(fragment.points.every((p) => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1));
  }
  assert.equal(eraseStroke(stroke, { x: 50, y: 0 }, 100).length, 0);
  assert.deepEqual(eraseStroke(stroke, { x: 50, y: 100 }, 9), [[{ x: 0, y: 0 }, { x: 100, y: 0 }]]);
  assert.equal(eraseStroke({ ...stroke, points: [{ x: .5, y: 0 }] }, { x: 50, y: 0 }, 9).length, 0);
});

test("lasso follows polygon rather than its rectangular bounding box", () => {
  const polygon = [{ x: -10, y: -10 }, { x: 300, y: -10 }, { x: -10, y: 300 }];
  assert.equal(polygonContains({ ...element("inside", "sticky"), w: 30, h: 30 }, polygon), true);
  assert.equal(polygonContains({ ...element("outside", "sticky"), x: 180, y: 180, w: 30, h: 30 }, polygon), false);
  assert.equal(polygonContains(element("short", "text"), polygon.slice(0, 2)), false);
});

test("text edits shift preserved styles and retain insertion formatting", () => {
  const original = { ...element("text", "text"), textStyles: [{ start: 6, end: 10, bold: true }] };
  const inserted = parseElement(editedText(original, "Hallo neue Welt"));
  assert.deepEqual(inserted.textStyles, [{ start: 11, end: 15, bold: true }]);
  const deleted = parseElement(editedText(original, "Hallo"));
  assert.deepEqual(deleted.textStyles, []);
  const inside = parseElement(editedText(original, "Hallo WXXelt"));
  assert.ok(inside.textStyles.some((style) => style.start <= 7 && style.end >= 9 && style.bold));
});

test("new formats survive import; malformed sizes, ranges, groups and slide ratios fail explicitly", () => {
  const slide = { ...element("slide", "presentation"), w: 640, h: 360, slideNumber: 7 };
  assert.equal(parseImport({ format: "uniboard", version: 2, name: "Slides", elements: [slide] }).elements[0].slideNumber, 7);
  for (const fields of [{ fontSize: 0 }, { italic: "yes" }, { textStyles: [{ start: 0, end: 300 }] },
    { groupId: "outer", groupPath: ["inner"] }, { parentId: "other" }]) {
    assert.throws(() => parseElement({ ...element("bad", "text"), ...fields }));
  }
  for (const fields of [{ w: 500 }, { groupId: "group" }, { slideNumber: 0 }]) assert.throws(() => parseElement({ ...slide, ...fields }));
});
