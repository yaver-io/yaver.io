// Pure helpers for the PC rescue screen (HDMI capture + USB keyboard/mouse).
// No React Native imports, so the rules are testable with node --test.

import type { Stroke } from "./pcKeys.ts";

export type Modifier = "ctrl" | "alt" | "shift" | "win";
export const MODIFIERS: readonly Modifier[] = ["ctrl", "alt", "shift", "win"];

export const KEYS: readonly { key: string; label: string }[] = [
  { key: "esc", label: "Esc" },
  { key: "tab", label: "Tab" },
  { key: "enter", label: "Enter" },
  { key: "up", label: "↑" },
  { key: "down", label: "↓" },
  { key: "left", label: "←" },
  { key: "right", label: "→" },
  { key: "backspace", label: "⌫" },
  { key: "delete", label: "Del" },
  { key: "space", label: "Space" },
  ...Array.from({ length: 12 }, (_, i) => ({ key: `f${i + 1}`, label: `F${i + 1}` })),
  { key: "home", label: "Home" },
  { key: "end", label: "End" },
  { key: "pageup", label: "PgUp" },
  { key: "pagedown", label: "PgDn" },
  { key: "insert", label: "Ins" },
  { key: "win", label: "Win" },
  { key: "capslock", label: "Caps" },
  { key: "printscreen", label: "PrtSc" },
  { key: "menu", label: "Menu" },
];

/** Keys PCs commonly read right after power-on. */
export const START_KEYS = ["f2", "delete", "f12", "f10", "f9", "f8", "f11", "f1", "esc"] as const;

export type KvmAction = Record<string, string | number | boolean | Stroke[]>;

/** Which key each make reads after power-on: one-time boot menu, and BIOS setup.
 *  These are the usual keys; single models differ, so the screen always lets
 *  the user pick another one. */
export const PC_MAKES: readonly { id: string; label: string; boot: string; bios: string }[] = [
  { id: "dell", label: "Dell", boot: "f12", bios: "f2" },
  { id: "hp", label: "HP", boot: "f9", bios: "f10" },
  { id: "thinkpad", label: "ThinkPad", boot: "f12", bios: "f1" },
  { id: "lenovo", label: "Lenovo", boot: "f12", bios: "f2" },
  { id: "nuc", label: "Intel / ASUS NUC", boot: "f10", bios: "f2" },
  { id: "asus", label: "ASUS laptop", boot: "esc", bios: "f2" },
  { id: "asus-board", label: "ASUS board", boot: "f8", bios: "delete" },
  { id: "acer", label: "Acer", boot: "f12", bios: "f2" },
  { id: "msi", label: "MSI", boot: "f11", bios: "delete" },
  { id: "gigabyte", label: "Gigabyte", boot: "f12", bios: "delete" },
  { id: "asrock", label: "ASRock", boot: "f11", bios: "f2" },
];
export type StartGoal = "boot" | "bios";
export const START_MS = 90000;

export const keyLabel = (key: string) => (key === "delete" ? "Del" : key === "esc" ? "Esc" : key.toUpperCase());

/** The one key to press for a make, or null until the user has chosen. */
export function startKey(goal: StartGoal, makeId: string | null): string | null {
  return PC_MAKES.find((m) => m.id === makeId)?.[goal] ?? null;
}

/** Restart from the keyboard while the start key keeps being pressed. */
export const RESTART_CHORD: KvmAction = { kind: "key", key: "ctrl+alt+delete", keepRepeat: true };

export function chord(key: string, mods: readonly Modifier[]): KvmAction {
  const held = MODIFIERS.filter((m) => mods.includes(m));
  return { kind: "key", key: [...held, key].join("+") };
}

export type PointerEvent =
  | { type: "tap"; button: "left" | "right"; x: number; y: number; w: number; h: number }
  | { type: "drag"; x: number; y: number; x2: number; y2: number; w: number; h: number }
  | { type: "wheel"; delta: number };

/** Validates what the WebView reports and turns it into one stick action. */
export function pointerAction(ev: PointerEvent): KvmAction | null {
  if (ev.type === "wheel") {
    const delta = Math.max(-10, Math.min(10, Math.round(ev.delta)));
    return delta ? { kind: "wheel", delta } : null;
  }
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < ev.w && y < ev.h;
  if (!(ev.w > 0 && ev.h > 0) || !inside(ev.x, ev.y)) return null;
  if (ev.type === "tap") return { kind: "tap", button: ev.button, x: ev.x, y: ev.y, width: ev.w, height: ev.h };
  if (!inside(ev.x2, ev.y2)) return null;
  return { kind: "drag", x1: ev.x, y1: ev.y, x2: ev.x2, y2: ev.y2, width: ev.w, height: ev.h, durationMs: 250 };
}

/** Splits a touchpad movement into steps the stick accepts (one byte per axis). */
export function moveAction(dx: number, dy: number): { action: KvmAction | null; restX: number; restY: number } {
  const step = (v: number) => Math.max(-120, Math.min(120, Math.trunc(v))) || 0; // never -0
  const x = step(dx);
  const y = step(dy);
  return { action: x || y ? { kind: "move", dx: x, dy: y } : null, restX: dx - x, restY: dy - y };
}

/** What the screen does next after the box refuses control. */
export type ControlProblem = { code: string; message: string; retry: boolean };

/** The row in the box settings that the power messages point to. The box
 *  screen shows its row under this same name, so the two cannot drift. */
export const POWER_SETUP_ROW = "Turning the PC on";

/** The button on the side of the box locks it. Only that button unlocks it
 *  (desktop/agent/box_lock.go), so no screen offers an unlock. */
export const BOX_LOCKED_TEXT = "The box is locked with its button. Nobody can see or control the PC until it is unlocked at the box.";
/** Short form for a small tile. */
export const BOX_LOCKED_SHORT = "Locked with its button";

/** Does this answer of the box say it is locked? True for GET /kvm/status
 *  ({locked:true}, also inside its 503 answer) and for any refusal that carries
 *  KVM_LOCKED. Anything else, also no answer at all, is "not known to be locked". */
export function boxSaysLocked(body: unknown): boolean {
  const b = (body && typeof body === "object" ? body : {}) as { locked?: unknown; code?: unknown; error?: unknown };
  if (b.locked === true) return true;
  return /\bKVM_LOCKED\b/.test(`${typeof b.code === "string" ? b.code : ""} ${typeof b.error === "string" ? b.error : ""}`);
}

const PROBLEMS: Record<string, { message: string; retry: boolean }> = {
  KVM_TAKEN_OVER: { message: "Another device controls this PC now.", retry: false },
  KVM_LOCAL_ARM_REQUIRED: { message: "Press the button on the USB stick to allow control for 60 seconds, or hold it for 3 seconds to always allow this box.", retry: true },
  KVM_OFF: { message: "Remote control is switched off. Press the button on the USB stick to switch it on.", retry: true },
  KVM_LOCKED: { message: BOX_LOCKED_TEXT, retry: true },
  KVM_USB_NOT_READY: { message: "Waiting for the PC to see the USB stick. Is the PC starting?", retry: true },
  KVM_LEASE_REQUIRED: { message: "Reconnecting to the PC…", retry: true },
  KVM_NOT_PAIRED: { message: "This box has no USB stick yet. You can still watch the screen.", retry: false },
  KVM_PAIR_REQUIRED: { message: "The USB stick isn't paired with this box.", retry: false },
  KVM_AUTH_REQUIRED: { message: "The USB stick refused this box. Pair it again.", retry: false },
  KVM_KEY_UNSUPPORTED: { message: "The USB stick's software is too old for this key. Update it.", retry: false },
  KVM_ACTION_UNSUPPORTED: { message: "The USB stick's software is too old for this. Update it.", retry: false },
  KVM_KEYS_ONLY: { message: "The PC is in its BIOS, which only listens to keys. Use the arrows and Enter.", retry: false },
  KVM_POWER_DID_NOT_WAKE: { message: `The PC did not wake up. Add the power cable or its network address under "${POWER_SETUP_ROW}" in the box settings.`, retry: false },
  KVM_TEXT_LAYOUT_UNSUPPORTED: { message: "The USB stick can't type one of these characters.", retry: false },
  KVM_CAPTURE_NO_FRAME: { message: "No picture. Check the HDMI cable and that the PC is on.", retry: true },
  KVM_CAPTURE_START_FAILED: { message: "The capture card didn't start. Unplug it and plug it in again.", retry: true },
  KVM_ACCESS_ENDED: { message: "You no longer have access to this box.", retry: false },
  KVM_GUEST_NOT_ALLOWED: { message: "Only the owner of this box can do that.", retry: false },
  KVM_POWER_ALREADY_ON: { message: "The PC is already on.", retry: false },
  KVM_POWER_ALREADY_OFF: { message: "The PC is already off or asleep.", retry: false },
  KVM_POWER_BUSY: { message: "The box is still busy with the last power action.", retry: false },
  KVM_POWER_NO_WAY_ON: { message: `The box cannot turn this PC on yet. Set it up under "${POWER_SETUP_ROW}" in the box settings.`, retry: false },
  KVM_POWER_NO_CABLE: { message: "This needs the power cable.", retry: false },
  KVM_POWER_STICK_NEEDED: { message: "The USB stick doesn't answer, so the box can't tell if the PC is on.", retry: false },
  KVM_POWER_STILL_ON: { message: "The PC did not turn off. It may be asking about open programs. Look at its screen.", retry: false },
  KVM_POWER_CABLE_FAILED: { message: "The box could not use the power cable.", retry: false },
  KVM_POWER_WAKE_FAILED: { message: "The wake-up message could not be sent.", retry: false },
  KVM_POWER_BAD_ADDRESS: { message: "A network address looks like 01:23:45:67:89:ab.", retry: false },
  KVM_POWER_UNSURE: { message: "The box can't see whether the PC is on.", retry: false },
  KVM_CAPTURE_DEVICE_NOT_FOUND: { message: "The box can't find its capture card.", retry: true },
  // What the box types and reads by itself (list of programs, stop a program).
  KVM_RUN_BUSY: { message: "The box is still typing something else on the PC. Wait until it is done.", retry: false },
  KVM_RUN_STOPPED: { message: "The box stopped before it finished. Look at the PC's screen before you try again.", retry: false },
  KVM_READ_EMPTY: { message: "The list is not on the picture. Is the PC signed in? Look at its screen.", retry: false },
  KVM_READ_FAILED: { message: "The box could not read the picture. Try again.", retry: false },
  KVM_READ_UNAVAILABLE: { message: "This box cannot read text from the picture yet. Update the box, or read the list on the PC's screen.", retry: false },
  KVM_RECIPE_UNKNOWN: { message: "This box's software is too old for this. Update the box.", retry: false },
};

/** Box errors carry the stick's code inside the text, e.g.
 *  {code:"KVM_ACTION_REFUSED", error:"KVM_TAKEN_OVER: ..."}. */
export function controlProblem(body: unknown): ControlProblem {
  const b = (body && typeof body === "object" ? body : {}) as { code?: unknown; error?: unknown };
  const text = `${typeof b.error === "string" ? b.error : ""} ${typeof b.code === "string" ? b.code : ""}`;
  const codes = text.match(/KVM_[A-Z0-9_]+/g) ?? [];
  const known = codes.find((c) => c in PROBLEMS);
  if (known) return { code: known, ...PROBLEMS[known] };
  return { code: codes[0] ?? "KVM_UNREACHABLE", message: "The box didn't answer. Check its power and Wi-Fi.", retry: true };
}
