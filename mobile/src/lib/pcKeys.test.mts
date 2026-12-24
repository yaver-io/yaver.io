import test from "node:test";
import assert from "node:assert/strict";
import { ALTGR, CHECK_LIST, DEFAULT_SETUP, LAYOUTS, OPEN_LIST, PC_SYSTEMS, SHIFT, TMUX_LIST, WIN, checkSteps, openSteps, strokesFor, tmuxSteps, typeStrokes, type Stroke } from "./pcKeys.ts";

const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));

test("every layout has one character per key and types all of ASCII", () => {
  for (const l of LAYOUTS) {
    for (const keys of [l.plain, l.shift, l.altgr]) if (keys !== undefined) assert.equal([...keys].length, 48, l.id);
    for (const { id: os } of PC_SYSTEMS) for (const ch of ASCII) assert.ok(strokesFor(ch, { os, layout: l.id }), `${l.id} ${os} "${ch}"`);
    // Two different characters never share the same press.
    const seen = new Map<string, string>();
    for (const ch of ASCII) {
      const press = JSON.stringify(strokesFor(ch, { os: "linux", layout: l.id }));
      assert.equal(seen.get(press), undefined, `${l.id}: "${ch}" and "${seen.get(press)}"`);
      seen.set(press, ch);
    }
  }
});

test("a Turkish PC gets its own keys", () => {
  const tr = { os: "windows" as const, layout: "tr" };
  assert.deepEqual(strokesFor("i", tr), [[0x34, 0]]);
  assert.deepEqual(strokesFor("ı", tr), [[0x0c, 0]]);
  assert.deepEqual(strokesFor("@", tr), [[0x14, ALTGR]]);
  assert.deepEqual(strokesFor("/", tr), [[0x24, SHIFT]]);
  assert.deepEqual(strokesFor("~", tr), [[0x30, ALTGR], [0x2c, 0]]);
  assert.deepEqual(strokesFor("~", { ...tr, os: "linux" }), [[0x30, ALTGR]]);
});

test("text that cannot be typed is refused as a whole", () => {
  assert.deepEqual(typeStrokes("sudo ş", DEFAULT_SETUP), { strokes: [], unsupported: "ş" });
  assert.deepEqual(typeStrokes("c", DEFAULT_SETUP, ["ctrl"]).strokes, [[0x06, 1]]);
});

test("every shortcut works on every system and layout, and stays small enough", () => {
  for (const { id: os } of PC_SYSTEMS) for (const l of LAYOUTS) {
    const setup = { os, layout: l.id };
    for (const steps of [...OPEN_LIST.map((o) => openSteps(o.id, setup)), ...CHECK_LIST.map((k) => checkSteps(k.id, setup)), ...TMUX_LIST.map((t) => tmuxSteps(t.id, setup))]) {
      assert.ok(steps.length > 0);
      for (const s of steps) {
        if ("waitMs" in s) { assert.ok(s.waitMs < 10000); continue; }
        assert.ok(s.strokes.length > 0 && s.strokes.length <= 32);
        for (const [usage, mods] of s.strokes as Stroke[]) assert.ok(usage || mods);
      }
    }
  }
  assert.deepEqual(openSteps("programs", DEFAULT_SETUP), [{ strokes: [[0, WIN]] }]);
});
