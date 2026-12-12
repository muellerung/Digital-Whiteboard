import { test } from "node:test";
import assert from "node:assert/strict";
import { parseElement, parseImport } from "../dist/model.js";
import { editedText, eraseStroke, movesWith, normalizeStroke, polygonContains, recognizeLine, regroup, shapeContainsPoint, textBounds } from "../dist/whiteboard.js";

const element = (id, kind, zIndex = 0) => ({ id, kind, x: 0, y: 0, w: 200, h: 100, text: "Hallo Welt", color: "#fff0a6", version: 0, zIndex });

test("held-line recognition preserves horizontal, vertical, diagonal and reversed endpoints at different zooms", () => {
  const paths = [
    [{ x: 0, y: 0 }, { x: 40, y: 1 }, { x: 80, y: -1 }, { x: 120, y: 0 }],
    [{ x: 0, y: 120 }, { x: 1, y: 80 }, { x: -1, y: 40 }, { x: 0, y: 0 }],
    [{ x: 120, y: 60 }, { x: 80, y: 41 }, { x: 40, y: 19 }, { x: 0, y: 0 }]
  ];
  for (const zoom of [.15, .5, 1, 3]) for (const path of paths) {
    const points = path.map((p) => ({ x: p.x / zoom, y: p.y / zoom }));
    const line = recognizeLine(points, zoom);
    assert.deepEqual(line, [points[0], points.at(-1)]);
    const saved = parseElement(normalizeStroke({ ...element("line", "stroke"), strokeWidth: 8 }, line));
    assert.equal(saved.points.length, 2);
    assert.equal(saved.strokeWidth, 8);
  }
});

test("held-line recognition rejects dots, short marks, curves, corners and backtracking", () => {
  for (const points of [
    [], [{ x: 0, y: 0 }], [{ x: 0, y: 0 }, { x: 23, y: 0 }],
    [{ x: 0, y: 0 }, { x: 50, y: 20 }, { x: 100, y: 0 }],
    [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }],
    [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 0 }, { x: 120, y: 0 }],
    [{ x: 0, y: 0 }, { x: 20, y: 30 }, { x: 40, y: 0 }, { x: 0, y: 0 }]
  ]) assert.equal(recognizeLine(points, 1), null);
  assert.deepEqual(recognizeLine([{ x: 0, y: 0 }, { x: 24, y: 0 }], 1), [{ x: 0, y: 0 }, { x: 24, y: 0 }]);
});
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

test("ellipse text box is centered and inscribed, including tall and wide ellipses", () => {
  for (const [w, h] of [[300, 200], [80, 400], [500, 60], [20, 20]]) {
    const ellipse = { ...element("ellipse", "ellipse"), x: 50, y: 70, w, h }, box = textBounds(ellipse);
    assert.ok(box.w > 0 && box.h > 0);
    assert.ok(Math.abs(box.x + box.w / 2 - w / 2) < 1e-9);
    assert.ok(Math.abs(box.y + box.h / 2 - h / 2) < 1e-9);
    for (const x of [box.x, box.x + box.w]) for (const y of [box.y, box.y + box.h]) {
      assert.equal(shapeContainsPoint(ellipse, { x: ellipse.x + x, y: ellipse.y + y }), true);
    }
    assert.equal(shapeContainsPoint(ellipse, { x: ellipse.x + w / 2, y: ellipse.y + h / 2 }), true);
    assert.equal(shapeContainsPoint(ellipse, { x: ellipse.x, y: ellipse.y }), false, "Bounding-box corners are not part of an ellipse");
  }
  assert.deepEqual(textBounds(element("note", "sticky")), textBounds(element("rectangle", "rectangle")));
});

test("rectangles and ellipses accept associated handwriting and retain it on movement", () => {
  for (const kind of ["sticky", "rectangle", "ellipse"]) {
    const shape = element("shape", kind);
    const ink = { ...element("ink", "stroke", 1), parentId: "shape", points: [{ x: .4, y: .4 }, { x: .6, y: .6 }] };
    const imported = parseImport({ format: "uniboard", version: 2, name: "Handschrift", elements: [shape, ink] });
    assert.equal(imported.elements[1].parentId, shape.id);
    assert.equal(movesWith(shape, ink, new Map(imported.elements.map((e) => [e.id, e]))), true);
  }
  assert.throws(() => parseImport({ format: "uniboard", version: 2, name: "Falsches Ziel", elements: [
    element("shape", "frame"), { ...element("ink", "stroke"), parentId: "shape", points: [{ x: .5, y: .5 }] }
  ] }));
});
