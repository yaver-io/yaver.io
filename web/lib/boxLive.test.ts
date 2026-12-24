// Run from web/: node --experimental-strip-types --test lib/boxLive.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activityLabel, boxName, buttonName, controlProblem, dragAction, keyAction, keyChord, picturePoint, powerChoices,
  powerLabel, releaseWatcher, statusLine, tapAction, wheelSteps, KEY_BAR,
  type LiveState,
} from "./boxLive.ts";

const press = (key: string, code: string, held: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean; altGraph: boolean }> = {}) =>
  ({ key, code, ...held });

test("named keys keep the box's names", () => {
  assert.equal(keyChord(press("Escape", "Escape")), "esc");
  assert.equal(keyChord(press("Enter", "Enter")), "enter");
  assert.equal(keyChord(press("ArrowUp", "ArrowUp")), "up");
  assert.equal(keyChord(press("Delete", "Delete")), "delete");
  assert.equal(keyChord(press("PageDown", "PageDown")), "pagedown");
  assert.equal(keyChord(press("F2", "F2")), "f2");
  assert.equal(keyChord(press("F12", "F12")), "f12");
  assert.equal(keyChord(press(" ", "Space")), "space");
  assert.equal(keyChord(press("F13", "F13")), null);
});

test("letters and signs follow the physical key, not the local layout", () => {
  assert.equal(keyChord(press("a", "KeyA")), "a");
  assert.equal(keyChord(press("A", "KeyA", { shiftKey: true })), "shift+a");
  // A Turkish keyboard prints "ı" on the key a US keyboard calls I.
  assert.equal(keyChord(press("ı", "KeyI")), "i");
  assert.equal(keyChord(press("!", "Digit1", { shiftKey: true })), "shift+1");
  // "+" would split the chord, so it always travels as Shift and "=".
  assert.equal(keyChord(press("+", "Equal", { shiftKey: true })), "shift+=");
  assert.equal(keyChord(press("+", "NumpadAdd")), "shift+=");
  assert.equal(keyChord(press("*", "NumpadMultiply")), "shift+8");
  assert.equal(keyChord(press("7", "Numpad7")), "7");
  assert.equal(keyChord(press("Home", "Numpad7")), "home");
});

test("held keys come first, in the box's order", () => {
  assert.equal(keyChord(press("Delete", "Delete", { ctrlKey: true, altKey: true })), "ctrl+alt+delete");
  assert.equal(keyChord(press("Escape", "Escape", { shiftKey: true, ctrlKey: true })), "ctrl+shift+esc");
  assert.equal(keyChord(press("c", "KeyC", { ctrlKey: true })), "ctrl+c");
  assert.equal(keyChord(press("r", "KeyR", { metaKey: true })), "win+r");
  assert.equal(keyChord(press("Tab", "Tab", { altKey: true })), "alt+tab");
  // AltGr arrives as Ctrl+Alt on Windows; the PC needs the right Alt key.
  assert.equal(keyChord(press("@", "KeyQ", { ctrlKey: true, altKey: true, altGraph: true })), "altgr+q");
});

test("a held key alone sends nothing", () => {
  for (const key of ["Control", "Shift", "Alt", "Meta", "AltGraph", "Dead"]) {
    assert.equal(keyChord(press(key, key === "Control" ? "ControlLeft" : "")), null, key);
  }
  assert.equal(keyAction(press("Shift", "ShiftLeft")), null);
  assert.deepEqual(keyAction(press("Tab", "Tab")), { kind: "key", key: "tab" });
});

test("a key without a physical position is sent as its character", () => {
  assert.equal(keyChord(press("a", "")), "a");
  assert.equal(keyChord(press("A", "")), "shift+a");
  assert.equal(keyChord(press("+", "")), null);
  assert.equal(keyChord(press("é", "")), null);
});

test("every key bar button is a name the mapping could also produce", () => {
  assert.deepEqual(KEY_BAR.map((k) => k.key), ["esc", "f2", "f12", "delete", "win", "ctrl+alt+delete"]);
  assert.equal(KEY_BAR.filter((k) => k.ask).length, 1);
});

test("both Ctrl keys release the keyboard, one does not", () => {
  const w = releaseWatcher();
  assert.equal(w.down("ControlLeft"), false);
  assert.equal(w.down("KeyC"), false);
  assert.equal(w.down("ControlRight"), true);
  w.up("ControlLeft");
  assert.equal(w.down("ControlRight"), false);
  w.clear();
  assert.equal(w.down("ControlLeft"), false);
});

test("a click lands on the picture pixel under it", () => {
  const area = { left: 100, top: 50, width: 960, height: 540 };
  assert.deepEqual(picturePoint(100, 50, area, 1920, 1080), { x: 0, y: 0, w: 1920, h: 1080 });
  assert.deepEqual(picturePoint(580, 320, area, 1920, 1080), { x: 960, y: 540, w: 1920, h: 1080 });
  assert.deepEqual(picturePoint(1059.9, 589.9, area, 1920, 1080), { x: 1919, y: 1079, w: 1920, h: 1080 });
  assert.equal(picturePoint(1060, 590, area, 1920, 1080), null);
});

test("the bars beside a narrower picture are not the PC", () => {
  // A 4:3 picture in a 16:9 area: 720 wide, bars of 120 on each side.
  const area = { left: 0, top: 0, width: 960, height: 540 };
  assert.equal(picturePoint(60, 270, area, 1024, 768), null);
  assert.equal(picturePoint(900, 270, area, 1024, 768), null);
  assert.deepEqual(picturePoint(120, 0, area, 1024, 768), { x: 0, y: 0, w: 1024, h: 768 });
  assert.deepEqual(picturePoint(480, 270, area, 1024, 768), { x: 512, y: 384, w: 1024, h: 768 });
  // And a wider picture gets bars above and below.
  assert.equal(picturePoint(480, 10, { left: 0, top: 0, width: 800, height: 800 }, 1920, 1080), null);
  assert.equal(picturePoint(10, 10, area, 0, 0), null);
});

test("clicks, drags and the wheel become box actions", () => {
  assert.equal(buttonName(0), "left");
  assert.equal(buttonName(1), "middle");
  assert.equal(buttonName(2), "right");
  assert.equal(buttonName(3), null);
  const p = { x: 10, y: 20, w: 1920, h: 1080 };
  assert.deepEqual(tapAction(p, "right"), { kind: "tap", button: "right", x: 10, y: 20, width: 1920, height: 1080 });
  assert.equal(tapAction(null, "left"), null);
  assert.deepEqual(dragAction(p, { x: 30, y: 40 }), { kind: "drag", x1: 10, y1: 20, x2: 30, y2: 40, width: 1920, height: 1080, durationMs: 250 });
  assert.equal(dragAction(p, null), null);
});

test("the wheel: down in the browser is minus for the PC, small moves add up", () => {
  assert.deepEqual(wheelSteps(0, 100), { action: { kind: "wheel", delta: -1 }, rest: 0 });
  assert.deepEqual(wheelSteps(0, -200), { action: { kind: "wheel", delta: 2 }, rest: 0 });
  const a = wheelSteps(0, 40);
  assert.equal(a.action, null);
  const b = wheelSteps(a.rest, 40);
  assert.equal(b.action, null);
  const c = wheelSteps(b.rest, 40);
  assert.deepEqual(c.action, { kind: "wheel", delta: -1 });
  assert.ok(Math.abs(c.rest - 0.2) < 1e-9);
  // Line mode (Firefox): three lines are one step.
  assert.deepEqual(wheelSteps(0, 3, 1).action, { kind: "wheel", delta: -1 });
  // Never more than ten steps in one go.
  assert.deepEqual(wheelSteps(0, 5000).action, { kind: "wheel", delta: -10 });
});

test("box errors become plain sentences", () => {
  const taken = controlProblem({ ok: false, code: "KVM_ACTION_REFUSED", error: "KVM_TAKEN_OVER: another device controls this PC" });
  assert.equal(taken.code, "KVM_TAKEN_OVER");
  assert.equal(taken.message, "Another device controls this PC now.");
  assert.equal(taken.retry, false);
  assert.equal(controlProblem({ code: "KVM_CAPTURE_NO_FRAME" }).retry, true);
  assert.equal(controlProblem({ error: "KVM_RUN_BUSY: the box is still typing \"Type text\"" }).code, "KVM_RUN_BUSY");
  const gone = controlProblem(null);
  assert.equal(gone.code, "KVM_UNREACHABLE");
  assert.equal(gone.retry, true);
  assert.equal(controlProblem({ error: "KVM_SOMETHING_NEW: x" }).code, "KVM_SOMETHING_NEW");
  // No message leaks the product's inner words.
  for (const code of ["KVM_TAKEN_OVER", "KVM_LEASE_REQUIRED", "KVM_LOCKED", "KVM_KEYS_ONLY", "KVM_POWER_UNSURE", "KVM_NOPE"]) {
    assert.doesNotMatch(controlProblem({ code }).message, /KVM|session|lease/i, code);
  }
});

test("idle and busy read like the phone", () => {
  assert.equal(activityLabel({ picture: true, kind: "picture", activity: "idle", idleSec: 725 }), "Still for 12 min");
  assert.equal(activityLabel({ picture: true, kind: "picture", activity: "busy", busySec: 40 }), "Busy for 40 s");
  assert.equal(activityLabel({ picture: true, kind: "picture", activity: "idle", idleSec: 3725 }), "Still for 1 h 2 min");
  assert.equal(activityLabel({ picture: false, kind: "none" }), "");
  assert.equal(activityLabel(null), "");
});

test("the status line says the most important thing", () => {
  const base: LiveState = { connected: true, live: true, video: true, wantControl: false, controlling: false, keyboard: false };
  assert.deepEqual(statusLine({ ...base, connected: false }), { text: "Connecting to the box…", tone: "wait" });
  assert.deepEqual(statusLine({ ...base, connected: false, connectError: "The box didn't answer. Check its power and Wi-Fi." }),
    { text: "The box didn't answer. Check its power and Wi-Fi.", tone: "problem" });
  assert.equal(statusLine({ ...base, live: false }).text, "Waiting for the PC's picture…");
  assert.equal(statusLine({ ...base, live: false, viewProblem: controlProblem({ code: "KVM_CAPTURE_NO_FRAME" }) }).text,
    "No picture. Check the HDMI cable and that the PC is on.");
  assert.deepEqual(statusLine({ ...base, problem: controlProblem({ error: "KVM_TAKEN_OVER: x" }) }),
    { text: "Another device controls this PC now.", tone: "problem" });
  assert.equal(statusLine({ ...base, problem: controlProblem({ code: "KVM_USB_NOT_READY" }) }).tone, "wait");
  assert.equal(statusLine(base).text, "Live · Watching only");
  assert.equal(statusLine({ ...base, video: false, wantControl: true }).text, "Live, updating every moment · Getting control…");
  assert.equal(
    statusLine({ ...base, wantControl: true, controlling: true, keyboard: true, screen: { picture: true, kind: "picture", activity: "idle", idleSec: 90 } }).text,
    "Live · Still for 1 min · Your keyboard and mouse go to the PC",
  );
  assert.equal(statusLine({ ...base, wantControl: true, controlling: true, screen: { picture: true, kind: "bios" } }).text,
    "Live · PC is in its BIOS · Click the picture to use your keyboard");
  for (const s of [base, { ...base, live: false }, { ...base, wantControl: true, controlling: true }]) {
    assert.doesNotMatch(statusLine(s).text, /KVM|session|lease/i);
  }
});

test("the power menu offers what fits the PC's state", () => {
  assert.equal(powerLabel(null), "Checking the PC…");
  assert.equal(powerLabel({ pc: "on" }), "The PC is on.");
  assert.deepEqual(powerChoices(null), []);
  assert.deepEqual(powerChoices({ pc: "on", canForce: true }).map((c) => c.do), ["off", "restart", "force_off"]);
  assert.deepEqual(powerChoices({ pc: "on" }).map((c) => c.do), ["off", "restart"]);
  assert.deepEqual(powerChoices({ pc: "off", canForce: true }).map((c) => c.do), ["on"]);
  assert.deepEqual(powerChoices({ pc: "unknown", canForce: true }).map((c) => c.do), ["on", "force_off"]);
  for (const c of powerChoices({ pc: "on", canForce: true })) assert.ok(c.title.endsWith("?") && c.warn && c.yes);
});

test("a box shows its short name", () => {
  assert.equal(boxName({ alias: "office", name: "DESKTOP-1" }), "office");
  assert.equal(boxName({ name: "DESKTOP-1" }), "DESKTOP-1");
  assert.equal(boxName({}), "PC");
});
