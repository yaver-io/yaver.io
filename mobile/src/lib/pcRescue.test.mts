import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { KEYS, PC_MAKES, POWER_SETUP_ROW, RESTART_CHORD, START_KEYS, START_MS, BOX_LOCKED_SHORT, BOX_LOCKED_TEXT, boxSaysLocked, chord, controlProblem, moveAction, pointerAction, startKey } from "./pcRescue.ts";

test("every key the phone offers exists in the stick firmware", () => {
  const fw = fs.readFileSync(new URL("../../../hardware/yaver-physical-kvm/firmware/src/main.cpp", import.meta.url), "utf8");
  assert.match(fw, /KEY_F1 \+ number - 1/);
  for (const key of [...KEYS.map((k) => k.key), ...START_KEYS, "ctrl", "alt", "shift", "win"]) {
    if (/^f([1-9]|1[0-2])$/.test(key)) continue;
    assert.ok(fw.includes(`name == "${key}"`), `firmware has no key "${key}"`);
  }
  assert.ok(fw.includes('kind == "key_repeat"'));
});

test("start-up keys are ones the stick can press, and survive the restart", () => {
  const known = new Set(KEYS.map((k) => k.key));
  for (const m of PC_MAKES) for (const k of [m.boot, m.bios]) {
    assert.ok(known.has(k), `${m.id}: ${k}`);
    assert.ok((START_KEYS as readonly string[]).includes(k), `${m.id}: ${k} cannot be chosen by hand`);
  }
  assert.equal(startKey("boot", "dell"), "f12");
  assert.equal(startKey("bios", null), null);
  const fw = fs.readFileSync(new URL("../../../hardware/yaver-physical-kvm/firmware/src/main.cpp", import.meta.url), "utf8");
  assert.ok(START_MS <= Number(/kRepeatMaxMs = (\d+)/.exec(fw)?.[1]));
  assert.equal(RESTART_CHORD.keepRepeat, true);
  assert.match(fw, /if \(!\(in\["keepRepeat"\] \| false\)\) stopRepeat\(\);/);
});

test("chords keep modifier order", () => {
  assert.deepEqual(chord("delete", ["alt", "ctrl"]), { kind: "key", key: "ctrl+alt+delete" });
  assert.deepEqual(chord("f2", []), { kind: "key", key: "f2" });
});

test("pointer events outside the picture are dropped", () => {
  assert.equal(pointerAction({ type: "tap", button: "left", x: 1280, y: 5, w: 1280, h: 720 }), null);
  assert.equal(pointerAction({ type: "tap", button: "left", x: NaN, y: 5, w: 1280, h: 720 }), null);
  assert.deepEqual(pointerAction({ type: "tap", button: "right", x: 10, y: 5, w: 1280, h: 720 }),
    { kind: "tap", button: "right", x: 10, y: 5, width: 1280, height: 720 });
  assert.equal(pointerAction({ type: "wheel", delta: 0 }), null);
});

test("touchpad movement is never lost, only split", () => {
  assert.deepEqual(moveAction(300, -0.4), { action: { kind: "move", dx: 120, dy: 0 }, restX: 180, restY: -0.4 });
  assert.equal(moveAction(0.6, 0.2).action, null);
});

test("a second controller stops retries, a restarting PC does not", () => {
  assert.equal(controlProblem({ code: "KVM_ACTION_REFUSED", error: "KVM_TAKEN_OVER: another device" }).retry, false);
  assert.equal(controlProblem({ code: "KVM_SESSION_REFUSED", error: "bridge 409 KVM_USB_NOT_READY: x" }).retry, true);
  assert.equal(controlProblem(null).code, "KVM_UNREACHABLE");
  // Locked with the button on the box: say so, and go on by itself after the unlock.
  const locked = controlProblem({ code: "KVM_LOCKED", error: "KVM_LOCKED: the box is locked" });
  assert.ok(locked.retry && locked.message.includes("unlocked at the box"));
});

test("trust covers input only, never pairing or firmware updates", () => {
  const fw = fs.readFileSync(new URL("../../../hardware/yaver-physical-kvm/firmware/src/main.cpp", import.meta.url), "utf8");
  const body = (name: string) => {
    const start = fw.indexOf(`static void ${name}() {`);
    assert.ok(start >= 0, name);
    return fw.slice(start, fw.indexOf("\n}\n", start));
  };
  for (const name of ["handleOpen", "handleHeartbeat"]) assert.match(body(name), /inputAllowed\(\)/, name);
  for (const name of ["handlePair", "handleUnpair", "handleFirmwareUpload"]) {
    assert.match(body(name), /beforeDeadline\(armedUntil\)/, name);
    assert.doesNotMatch(body(name), /inputAllowed\(\)/, name);
  }
});

test("power messages name the settings row that exists", () => {
  for (const code of ["KVM_POWER_NO_WAY_ON", "KVM_POWER_DID_NOT_WAKE"]) {
    const { message } = controlProblem({ code });
    assert.ok(message.includes(`"${POWER_SETUP_ROW}"`), message);
    assert.ok(!/under Power\b/.test(message), message);
  }
  // The box screen must show its row under the same name.
  const screen = fs.readFileSync(new URL("../../app/box.tsx", import.meta.url), "utf8");
  assert.match(screen, /<Line title=\{POWER_SETUP_ROW\}/);
});

test("what the box types and reads fails with its own words", () => {
  const empty = controlProblem({ code: "KVM_READ_EMPTY", error: "KVM_READ_EMPTY: the list is not on the picture" });
  assert.equal(empty.code, "KVM_READ_EMPTY");
  assert.match(empty.message, /signed in/);
  for (const code of ["KVM_RUN_BUSY", "KVM_RUN_STOPPED", "KVM_READ_FAILED", "KVM_READ_UNAVAILABLE", "KVM_RECIPE_UNKNOWN"]) {
    assert.notEqual(controlProblem({ code }).message, controlProblem(null).message, code);
  }
});

test("a box locked with its button says so, never a connection error", () => {
  const sentence = "The box is locked with its button. Nobody can see or control the PC until it is unlocked at the box.";
  assert.equal(BOX_LOCKED_TEXT, sentence);
  // What the box really answers (desktop/agent/box_lock.go, physical_kvm.go handlePhysicalKVMView).
  const refused = { ok: false, code: "KVM_LOCKED", error: "KVM_LOCKED: the box is locked; hold the button on its side for 2 seconds to unlock it" };
  assert.equal(controlProblem(refused).message, sentence);
  assert.notEqual(controlProblem(refused).message, controlProblem(null).message);
  assert.equal(controlProblem(refused).retry, true); // it opens by itself once the box is unlocked
  assert.doesNotMatch(`${BOX_LOCKED_TEXT} ${BOX_LOCKED_SHORT}`, /\b(KVM|lease|token|agent|runner|session)\b/i);
});

test("the lock is read from the box's own answer only", () => {
  assert.equal(boxSaysLocked({ ok: true, locked: true, ready: false }), true); // GET /kvm/status
  assert.equal(boxSaysLocked({ ok: false, code: "KVM_NOT_READY", locked: true }), true); // its 503 answer
  assert.equal(boxSaysLocked({ ok: false, code: "KVM_LOCKED", error: "KVM_LOCKED: the box is locked" }), true);
  assert.equal(boxSaysLocked({ ok: false, code: "KVM_FAILED", error: "bridge 423 KVM_LOCKED: x" }), true);
  assert.equal(boxSaysLocked({ ok: true, locked: false }), false);
  assert.equal(boxSaysLocked({ ok: true, locked: "true" }), false);
  assert.equal(boxSaysLocked({ ok: false, code: "KVM_LOCKED_OUT" }), false);
  for (const nothing of [null, undefined, "", "KVM_LOCKED", 7, []]) assert.equal(boxSaysLocked(nothing), false);
});
