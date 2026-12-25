// Pure rules for the web "live PC" page (web/components/box/LivePc.tsx): which
// key a browser key press becomes, where a click lands in the PC's picture, and
// what to tell the user when the box refuses. No DOM and no React here, so it
// runs under `node --experimental-strip-types --test`.
//
// The wording and the box protocol mirror the phone: mobile/src/lib/pcRescue.ts
// and mobile/src/lib/boxRecipes.ts. web/ and mobile/ have no shared build.

export type BoxAction = Record<string, string | number | boolean>;

// ── Keys ────────────────────────────────────────────────────────────────────

/** The part of a browser KeyboardEvent the mapping reads. */
export type KeyPress = {
  key: string;
  code: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  /** True when the right Alt of a European keyboard (AltGr) is held. */
  altGraph?: boolean;
};

const NAMED: Record<string, string> = {
  Escape: "esc", Tab: "tab", Enter: "enter", Backspace: "backspace", Delete: "delete", Insert: "insert",
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
  Home: "home", End: "end", PageUp: "pageup", PageDown: "pagedown",
  CapsLock: "capslock", PrintScreen: "printscreen", ContextMenu: "menu", Pause: "pause",
};

// Physical keys, named by what a US keyboard prints on them. The USB stick
// presses that same physical key, and the PC reads it in its own layout, so
// the page behaves like a keyboard plugged into the PC.
const BY_CODE: Record<string, string> = {
  Space: "space", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\",
  Semicolon: ";", Quote: "'", Backquote: "`", Comma: ",", Period: ".", Slash: "/",
  NumpadEnter: "enter", NumpadDecimal: ".", NumpadDivide: "/", NumpadSubtract: "-",
};
// Keys the number pad has and the main block only reaches with Shift.
const BY_CODE_SHIFTED: Record<string, string> = { NumpadMultiply: "8", NumpadAdd: "=" };

const HELD_ALONE = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "OS", "Fn", "Dead", "Unidentified", "Process"]);

function plainKey(press: KeyPress): { name: string; shift?: boolean } | null {
  const fn = /^F([1-9]|1[0-2])$/.exec(press.key);
  if (fn) return { name: `f${fn[1]}` };
  if (NAMED[press.key]) return { name: NAMED[press.key] };
  const letter = /^Key([A-Z])$/.exec(press.code);
  if (letter) return { name: letter[1].toLowerCase() };
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(press.code);
  if (digit) return { name: digit[1] };
  if (BY_CODE[press.code]) return { name: BY_CODE[press.code] };
  if (BY_CODE_SHIFTED[press.code]) return { name: BY_CODE_SHIFTED[press.code], shift: true };
  if (HELD_ALONE.has(press.key)) return null;
  // No physical key reported (some on-screen keyboards): send the character.
  if (!press.code && press.key.length === 1 && press.key !== "+" && press.key >= " " && press.key <= "~") {
    return { name: press.key === " " ? "space" : press.key.toLowerCase(), shift: press.key !== press.key.toLowerCase() };
  }
  return null;
}

/** The key name the box understands, e.g. "ctrl+shift+esc", or null when the
 *  press is only a held key (Ctrl, Shift…) or a key the stick does not have. */
export function keyChord(press: KeyPress): string | null {
  const key = plainKey(press);
  if (!key) return null;
  // Windows reports AltGr as Ctrl+Alt; the PC wants the right Alt key itself.
  const held = press.altGraph
    ? ["altgr"]
    : [press.ctrlKey ? "ctrl" : "", press.altKey ? "alt" : ""];
  if (press.shiftKey || key.shift) held.push("shift");
  if (press.metaKey) held.push("win");
  return [...held.filter(Boolean), key.name].join("+");
}

export function keyAction(press: KeyPress): BoxAction | null {
  const key = keyChord(press);
  return key ? { kind: "key", key } : null;
}

/** Both Ctrl keys at once give the keyboard back to this computer. Feed it
 *  every key-down and key-up; it answers true on the press that completes it. */
export function releaseWatcher(): { down(code: string): boolean; up(code: string): void; clear(): void } {
  const held = new Set<string>();
  return {
    down(code) {
      if (code === "ControlLeft" || code === "ControlRight") held.add(code);
      return held.size === 2;
    },
    up(code) { held.delete(code); },
    clear() { held.clear(); },
  };
}

/** The buttons under the picture. */
export const KEY_BAR: readonly { key: string; label: string; ask?: boolean }[] = [
  { key: "esc", label: "Esc" },
  { key: "f2", label: "F2" },
  { key: "f12", label: "F12" },
  { key: "delete", label: "Del" },
  { key: "win", label: "Win" },
  { key: "ctrl+alt+delete", label: "Ctrl+Alt+Del", ask: true },
];

// ── Mouse ───────────────────────────────────────────────────────────────────

export type Box = { left: number; top: number; width: number; height: number };

/** Where a point of the page lands in the PC's picture, in picture pixels.
 *  The picture is shown whole inside `area` (letterboxed), so the bars beside
 *  it are not part of the PC: a point there gives null. */
export function picturePoint(
  clientX: number, clientY: number, area: Box, pictureW: number, pictureH: number,
): { x: number; y: number; w: number; h: number } | null {
  if (!(pictureW > 0 && pictureH > 0 && area.width > 0 && area.height > 0)) return null;
  const scale = Math.min(area.width / pictureW, area.height / pictureH);
  const x = Math.floor((clientX - area.left - (area.width - pictureW * scale) / 2) / scale);
  const y = Math.floor((clientY - area.top - (area.height - pictureH * scale) / 2) / scale);
  if (x < 0 || y < 0 || x >= pictureW || y >= pictureH) return null;
  return { x, y, w: pictureW, h: pictureH };
}

/** Browser mouse button number to the box's button name. */
export function buttonName(button: number): "left" | "middle" | "right" | null {
  return button === 0 ? "left" : button === 1 ? "middle" : button === 2 ? "right" : null;
}

export function tapAction(point: { x: number; y: number; w: number; h: number } | null, button: "left" | "middle" | "right"): BoxAction | null {
  if (!point) return null;
  return { kind: "tap", button, x: point.x, y: point.y, width: point.w, height: point.h };
}

/** A press that ended somewhere else is a drag; closer than this it is a click. */
export const DRAG_FROM_PX = 6;

export function dragAction(
  from: { x: number; y: number; w: number; h: number } | null, to: { x: number; y: number } | null,
): BoxAction | null {
  if (!from || !to) return null;
  return { kind: "drag", x1: from.x, y1: from.y, x2: to.x, y2: to.y, width: from.w, height: from.h, durationMs: 250 };
}

const WHEEL_STEP_PX = 100; // one notch of a normal mouse wheel
const WHEEL_STEP_LINES = 3;

/** Collects wheel movement until it is worth one step. A browser counts down
 *  as plus; the PC's mouse counts up as plus. */
export function wheelSteps(rest: number, deltaY: number, deltaMode = 0): { action: BoxAction | null; rest: number } {
  const unit = deltaMode === 1 ? WHEEL_STEP_LINES : deltaMode === 2 ? 1 : WHEEL_STEP_PX;
  const total = rest + deltaY / unit;
  const steps = Math.max(-10, Math.min(10, Math.trunc(total)));
  if (!steps) return { action: null, rest: total };
  return { action: { kind: "wheel", delta: -steps }, rest: total - Math.trunc(total) };
}

// ── What the box says ───────────────────────────────────────────────────────

export type ControlProblem = { code: string; message: string; retry: boolean };

const PROBLEMS: Record<string, { message: string; retry: boolean }> = {
  KVM_TAKEN_OVER: { message: "Another device controls this PC now.", retry: false },
  KVM_LOCAL_ARM_REQUIRED: { message: "Press the button on the USB stick to allow control for 60 seconds, or hold it for 3 seconds to always allow this box.", retry: true },
  KVM_OFF: { message: "Remote control is switched off. Press the button on the USB stick to switch it on.", retry: true },
  KVM_LOCKED: { message: "The box is locked. Hold the button on its side for 2 seconds to unlock it.", retry: true },
  KVM_USB_NOT_READY: { message: "Waiting for the PC to see the USB stick. Is the PC starting?", retry: true },
  KVM_LEASE_REQUIRED: { message: "Reconnecting to the PC…", retry: true },
  KVM_NOT_PAIRED: { message: "This box has no USB stick yet. You can still watch the screen.", retry: false },
  KVM_PAIR_REQUIRED: { message: "The USB stick isn't paired with this box.", retry: false },
  KVM_AUTH_REQUIRED: { message: "The USB stick refused this box. Pair it again.", retry: false },
  KVM_KEY_UNSUPPORTED: { message: "The USB stick's software is too old for this key. Update it.", retry: false },
  KVM_ACTION_UNSUPPORTED: { message: "The USB stick's software is too old for this. Update it.", retry: false },
  KVM_KEYS_ONLY: { message: "The PC is in its BIOS, which only listens to keys. Use the arrows and Enter.", retry: false },
  KVM_POWER_DID_NOT_WAKE: { message: "The PC did not wake up. Add the power cable or its network address under Power in the box settings.", retry: false },
  KVM_TEXT_LAYOUT_UNSUPPORTED: { message: "The USB stick can't type one of these characters.", retry: false },
  KVM_RUN_BUSY: { message: "The box is still typing. Wait until it has finished.", retry: false },
  KVM_RUN_STOPPED: { message: "The box stopped before it finished. Look at the PC's screen.", retry: false },
  KVM_READ_EMPTY: { message: "The list is not on the picture. Is the PC signed in? Look at its screen.", retry: false },
  KVM_READ_UNAVAILABLE: { message: "This box cannot read text from the picture yet. Read the list on the PC's screen.", retry: false },
  KVM_READ_FAILED: { message: "The box could not read the list from the picture. Try again.", retry: false },
  KVM_CAPTURE_NO_FRAME: { message: "No picture. Check the HDMI cable and that the PC is on.", retry: true },
  KVM_CAPTURE_START_FAILED: { message: "The capture card didn't start. Unplug it and plug it in again.", retry: true },
  KVM_ACCESS_ENDED: { message: "You no longer have access to this box.", retry: false },
  KVM_GUEST_NOT_ALLOWED: { message: "Only the owner of this box can do that.", retry: false },
  KVM_POWER_ALREADY_ON: { message: "The PC is already on.", retry: false },
  KVM_POWER_ALREADY_OFF: { message: "The PC is already off or asleep.", retry: false },
  KVM_POWER_BUSY: { message: "The box is still busy with the last power action.", retry: false },
  KVM_POWER_NO_WAY_ON: { message: "The box cannot turn this PC on yet. Set it up under Power in the box settings.", retry: false },
  KVM_POWER_NO_CABLE: { message: "This needs the power cable.", retry: false },
  KVM_POWER_STICK_NEEDED: { message: "The USB stick doesn't answer, so the box can't tell if the PC is on.", retry: false },
  KVM_POWER_STILL_ON: { message: "The PC did not turn off. It may be asking about open programs. Look at its screen.", retry: false },
  KVM_POWER_CABLE_FAILED: { message: "The box could not use the power cable.", retry: false },
  KVM_POWER_WAKE_FAILED: { message: "The wake-up message could not be sent.", retry: false },
  KVM_POWER_BAD_ADDRESS: { message: "A network address looks like 01:23:45:67:89:ab.", retry: false },
  KVM_POWER_UNSURE: { message: "The box can't see whether the PC is on.", retry: false },
  KVM_AI_INVALID: { message: "The box did not accept this way to start a tool. Check the name and the folder, and keep to twelve at most.", retry: false },
  KVM_AI_UNKNOWN: { message: "The box does not have this way to start a tool any more. Close this panel and open it again.", retry: false },
  KVM_CAPTURE_DEVICE_NOT_FOUND: { message: "The box can't find its capture card.", retry: true },
};

export const UNREACHABLE = "KVM_UNREACHABLE";

/** Box errors carry the stick's code inside the text, e.g.
 *  {code:"KVM_ACTION_REFUSED", error:"KVM_TAKEN_OVER: ..."}. */
export function controlProblem(body: unknown): ControlProblem {
  const b = (body && typeof body === "object" ? body : {}) as { code?: unknown; error?: unknown };
  const text = `${typeof b.error === "string" ? b.error : ""} ${typeof b.code === "string" ? b.code : ""}`;
  const codes = text.match(/KVM_[A-Z0-9_]+/g) ?? [];
  const known = codes.find((c) => c in PROBLEMS);
  if (known) return { code: known, ...PROBLEMS[known] };
  return { code: codes[0] ?? UNREACHABLE, message: "The box didn't answer. Check its power and Wi-Fi.", retry: true };
}

// ── Status line ─────────────────────────────────────────────────────────────

export type BoxScreen = {
  picture: boolean; kind: "none" | "black" | "bios" | "picture";
  activity?: "busy" | "idle"; idleSec?: number; busySec?: number;
};

/** "Still for 12 min", "Busy for 40 s", or "" when there is no picture. */
export function activityLabel(s: BoxScreen | null): string {
  if (!s || !s.picture || !s.activity) return "";
  const sec = s.activity === "idle" ? s.idleSec ?? 0 : s.busySec ?? 0;
  const span = sec >= 3600 ? `${Math.floor(sec / 3600)} h ${Math.floor((sec % 3600) / 60)} min` : sec >= 60 ? `${Math.floor(sec / 60)} min` : `${sec} s`;
  return s.activity === "idle" ? `Still for ${span}` : `Busy for ${span}`;
}

export type LiveState = {
  /** The page reached the box. */
  connected: boolean;
  /** Why the box could not be reached, when it could not. */
  connectError?: string;
  /** Pictures arrive. */
  live: boolean;
  /** Moving video (true) or single pictures (false). */
  video: boolean;
  /** The user asked to control the PC. */
  wantControl: boolean;
  /** The box granted control. */
  controlling: boolean;
  /** The keyboard of this computer goes to the PC. */
  keyboard: boolean;
  problem?: ControlProblem | null;
  viewProblem?: ControlProblem | null;
  screen?: BoxScreen | null;
};

/** The one line under the picture: the most important thing first. */
export function statusLine(s: LiveState): { text: string; tone: "ok" | "wait" | "problem" } {
  if (!s.connected) {
    return s.connectError ? { text: s.connectError, tone: "problem" } : { text: "Connecting to the box…", tone: "wait" };
  }
  if (s.problem) return { text: s.problem.message, tone: s.problem.retry ? "wait" : "problem" };
  if (!s.live) {
    if (s.viewProblem) return { text: s.viewProblem.message, tone: "problem" };
    return { text: "Waiting for the PC's picture…", tone: "wait" };
  }
  const parts = [s.video ? "Live" : "Live, updating every moment"];
  if (s.screen?.kind === "bios") parts.push("PC is in its BIOS");
  else if (s.screen?.kind === "black") parts.push("PC screen is black");
  const activity = activityLabel(s.screen ?? null);
  if (activity) parts.push(activity);
  if (s.wantControl && !s.controlling) parts.push("Getting control…");
  else if (s.controlling) parts.push(s.keyboard ? "Your keyboard and mouse go to the PC" : "Click the picture to use your keyboard");
  else parts.push("Watching only");
  return { text: parts.join(" · "), tone: "ok" };
}

// ── Power ───────────────────────────────────────────────────────────────────

export type PowerDo = "on" | "off" | "restart" | "force_off";
export type PowerState = {
  pc: "on" | "off" | "unknown"; cable?: boolean;
  canOn?: boolean; canForce?: boolean; canRestart?: boolean; doing?: string; problem?: string;
};

export function powerLabel(p: PowerState | null): string {
  if (!p) return "Checking the PC…";
  return p.pc === "on" ? "The PC is on." : p.pc === "off" ? "The PC is off or asleep." : "The box can't see whether the PC is on.";
}

export type PowerChoice = { do: PowerDo; label: string; title: string; warn: string; yes: string };

const POWER: Record<PowerDo, PowerChoice> = {
  on: { do: "on", label: "Turn on", title: "Turn the PC on?", warn: "The box starts the PC.", yes: "Turn on" },
  off: { do: "off", label: "Turn off", title: "Turn the PC off?", warn: "Unsaved work on it may be lost.", yes: "Turn off" },
  restart: { do: "restart", label: "Restart", title: "Restart the PC?", warn: "Unsaved work on it may be lost.", yes: "Restart" },
  force_off: { do: "force_off", label: "Force off", title: "Force the PC off?", warn: "Only when it is frozen. Unsaved work is lost.", yes: "Force off" },
};

/** What the power menu offers for the PC's state, same rules as the phone. */
export function powerChoices(p: PowerState | null): PowerChoice[] {
  if (!p) return [];
  const out: PowerChoice[] = [];
  if (p.pc !== "on") out.push(POWER.on);
  if (p.pc === "on") out.push(POWER.off, POWER.restart);
  if (p.canForce && p.pc !== "off") out.push(POWER.force_off);
  return out;
}

// ── Boxes list ──────────────────────────────────────────────────────────────

export function boxName(d: { alias?: string; name?: string }): string {
  return (d.alias || d.name || "PC").trim() || "PC";
}
