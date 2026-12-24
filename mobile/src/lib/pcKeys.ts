// What to press on the PC: typing in the PC's own keyboard layout, and the
// short key sequences that open a program or work tmux. Pure data and
// functions without React Native, so every Yaver app can share them.

/** One press: [USB usage, modifiers]. Modifiers in USB bit order. */
export type Stroke = [number, number];
export const CTRL = 1, SHIFT = 2, ALT = 4, WIN = 8, ALTGR = 64;
const ENTER: Stroke = [0x28, 0], SPACE: Stroke = [0x2c, 0];

export type PcOs = "windows" | "mac" | "linux";
export const PC_SYSTEMS: readonly { id: PcOs; label: string }[] = [
  { id: "windows", label: "Windows" }, { id: "mac", label: "Mac" }, { id: "linux", label: "Linux" },
];

// The keys in reading order, one character per key in the strings below.
const USAGES = [
  0x35, 0x1e, 0x1f, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x2d, 0x2e,
  0x14, 0x1a, 0x08, 0x15, 0x17, 0x1c, 0x18, 0x0c, 0x12, 0x13, 0x2f, 0x30,
  0x04, 0x16, 0x07, 0x09, 0x0a, 0x0b, 0x0d, 0x0e, 0x0f, 0x33, 0x34, 0x31,
  0x64, 0x1d, 0x1b, 0x06, 0x19, 0x05, 0x11, 0x10, 0x36, 0x37, 0x38,
];
interface Layout {
  id: string; label: string; plain: string; shift: string; altgr?: string;
  /** Accent keys: they wait for a second key, so a space must follow. */
  accents?: string;
  /** Accent keys on Windows only. */
  windowsAccents?: string;
}
// A blank means: nothing we would type is on that key.
export const LAYOUTS: readonly Layout[] = [
  { id: "us", label: "English (US)",
    plain: "`1234567890-=" + "qwertyuiop[]" + "asdfghjkl;'\\" + " zxcvbnm,./",
    shift: "~!@#$%^&*()_+" + "QWERTYUIOP{}" + "ASDFGHJKL:\"|" + " ZXCVBNM<>?" },
  { id: "gb", label: "English (UK)",
    plain: "`1234567890-=" + "qwertyuiop[]" + "asdfghjkl;'#" + "\\zxcvbnm,./",
    shift: "¬!\"£$%^&*()_+" + "QWERTYUIOP{}" + "ASDFGHJKL:@~" + "|ZXCVBNM<>?",
    altgr: "    €        " + "            " + "            " + "           " },
  { id: "tr", label: "Turkish Q",
    plain: "\"1234567890*-" + "qwertyuıopğü" + "asdfghjklşi," + "<zxcvbnmöç.",
    shift: "é!'^+%&/()=?_" + "QWERTYUIOPĞÜ" + "ASDFGHJKLŞİ;" + ">ZXCVBNMÖÇ:",
    altgr: "   #$  {[]}\\|" + "@ € ₺      ~" + "           `" + "|          ", windowsAccents: "^~`" },
  { id: "de", label: "German",
    plain: "^1234567890ß´" + "qwertzuiopü+" + "asdfghjklöä#" + "<yxcvbnm,.-",
    shift: "°!\"§$%&/()=?`" + "QWERTZUIOPÜ*" + "ASDFGHJKLÖÄ'" + ">YXCVBNM;:_",
    altgr: "  ²³   {[]}\\ " + "@ €        ~" + "            " + "|          ", accents: "^´`" },
  { id: "fr", label: "French",
    plain: "²&é\"'(-è_çà)=" + "azertyuiop $" + "qsdfghjklmù*" + "<wxcvbn,;:!",
    shift: " 1234567890°+" + "AZERTYUIOP £" + "QSDFGHJKLM%µ" + ">WXCVBN?./§",
    altgr: "  ~#{[|`\\^@]}" + "  €         " + "            " + "           ", windowsAccents: "~`" },
];
export type PcSetup = { os: PcOs; layout: string };
export const DEFAULT_SETUP: PcSetup = { os: "windows", layout: "us" };

const layoutOf = (setup: PcSetup) => LAYOUTS.find((l) => l.id === setup.layout) ?? LAYOUTS[0];

/** The presses for one character, or null when this keyboard cannot type it. */
export function strokesFor(ch: string, setup: PcSetup): Stroke[] | null {
  if (ch === "\n") return [ENTER];
  if (ch === "\t") return [[0x2b, 0]];
  if (ch === " ") return [SPACE];
  const l = layoutOf(setup);
  for (const [keys, mod] of [[l.plain, 0], [l.shift, SHIFT], [l.altgr ?? "", ALTGR]] as const) {
    const i = keys.indexOf(ch);
    if (i < 0) continue;
    const waits = (l.accents ?? "") + (setup.os === "windows" ? l.windowsAccents ?? "" : "");
    return waits.includes(ch) ? [[USAGES[i], mod], SPACE] : [[USAGES[i], mod]];
  }
  return null;
}

const MODIFIER_BITS: Record<string, number> = { ctrl: CTRL, shift: SHIFT, alt: ALT, win: WIN };

/** The whole text, or the first character that cannot be typed. Nothing is ever
 *  replaced by a similar character. */
export function typeStrokes(text: string, setup: PcSetup, mods: readonly string[] = []): { strokes: Stroke[]; unsupported?: string } {
  const held = mods.reduce((bits, m) => bits | (MODIFIER_BITS[m] ?? 0), 0);
  const strokes: Stroke[] = [];
  for (const ch of text.replace(/\r\n?/g, "\n").normalize("NFC")) {
    const s = strokesFor(ch, setup);
    if (!s) return { strokes: [], unsupported: ch };
    // With Ctrl held an accent key does not wait for a second key.
    if (held) strokes.push([s[0][0], s[0][1] | held]);
    else strokes.push(...s);
  }
  return { strokes };
}

export type Step = { strokes: Stroke[] } | { waitMs: number };
const PER_ACTION = 32; // keeps one request well below the 4 s the box waits

export function strokeSteps(strokes: Stroke[]): Step[] {
  const steps: Step[] = [];
  for (let i = 0; i < strokes.length; i += PER_ACTION) steps.push({ strokes: strokes.slice(i, i + PER_ACTION) });
  return steps;
}

export type OpenId = "claude" | "codex" | "terminal" | "claude-terminal" | "programs";
export const OPEN_LIST: readonly { id: OpenId; label: string }[] = [
  { id: "claude", label: "Claude Desktop" }, { id: "codex", label: "Codex" }, { id: "terminal", label: "Terminal" },
  { id: "claude-terminal", label: "Claude in a terminal" }, { id: "programs", label: "Programs menu" },
];

/** Opens a program the way a person at the keyboard would: through the PC's own
 *  search. The PC must be signed in; the picture shows what happened. */
export function openSteps(id: OpenId, setup: PcSetup): Step[] {
  const type = (text: string): Step[] => strokeSteps(typeStrokes(text, setup).strokes);
  const press = (ch: string, mods: string[]): Step => ({ strokes: typeStrokes(ch, setup, mods).strokes });
  const enter: Step = { strokes: [ENTER] };
  const search = (): Step => (setup.os === "mac" ? press(" ", ["win"]) : { strokes: [[0, WIN]] });
  const find = (name: string): Step[] => [search(), { waitMs: 900 }, ...type(name), { waitMs: 1500 }, enter];
  // Windows' Run box finds PowerShell on every version, also when search is slow.
  const run = (command: string): Step[] => [press("r", ["win"]), { waitMs: 900 }, ...type(command), enter];
  switch (id) {
    case "programs": return [search()];
    case "claude": return find("claude");
    case "codex": return find("codex");
    case "terminal":
      return setup.os === "windows" ? run("powershell") : setup.os === "mac" ? find("terminal") : [press("t", ["ctrl", "alt"])];
    case "claude-terminal":
      return setup.os === "windows" ? run("powershell -NoExit claude") : [...openSteps("terminal", setup), { waitMs: 2500 }, ...type("claude"), enter];
  }
}

export type CheckId = "address" | "internet" | "renew" | "tasks";
export const CHECK_LIST: readonly { id: CheckId; label: string }[] = [
  { id: "address", label: "Network details" }, { id: "internet", label: "Test internet" },
  { id: "renew", label: "Renew address" }, { id: "tasks", label: "What is running" },
];
const CHECKS: Record<PcOs, Record<CheckId, string>> = {
  windows: {
    address: "cmd /k ipconfig /all", internet: "cmd /k ping -n 4 1.1.1.1 & ping -n 4 yaver.io",
    renew: "cmd /k ipconfig /release & ipconfig /renew & ipconfig /flushdns", tasks: "taskmgr",
  },
  mac: {
    address: "ifconfig; netstat -rn -f inet", internet: "ping -c 4 1.1.1.1; ping -c 4 yaver.io",
    renew: "sudo ipconfig set en0 DHCP; sudo dscacheutil -flushcache", tasks: "top",
  },
  linux: {
    address: "ip addr; ip route; resolvectl status", internet: "ping -c 4 1.1.1.1; ping -c 4 yaver.io",
    renew: "sudo systemctl restart NetworkManager", tasks: "top",
  },
};
/** Runs a check on the PC itself; the answer is read from its screen. */
export function checkSteps(id: CheckId, setup: PcSetup): Step[] {
  const typed = strokeSteps(typeStrokes(CHECKS[setup.os][id], setup).strokes);
  const enter: Step = { strokes: [ENTER] };
  if (setup.os === "windows") return [{ strokes: typeStrokes("r", setup, ["win"]).strokes }, { waitMs: 900 }, ...typed, enter];
  return [...openSteps("terminal", setup), { waitMs: 2500 }, ...typed, enter];
}

export type TmuxId = "join" | "new" | "next" | "previous" | "right" | "below" | "pane" | "zoom" | "scroll" | "leave";
// tmux listens for Ctrl+B and then one key.
const TMUX: Record<Exclude<TmuxId, "join">, string> = {
  new: "c", next: "n", previous: "p", right: "%", below: "\"", pane: "o", zoom: "z", scroll: "[", leave: "d",
};
export const TMUX_LIST: readonly { id: TmuxId; label: string }[] = [
  { id: "join", label: "Start or join" }, { id: "new", label: "New window" }, { id: "next", label: "Next" },
  { id: "previous", label: "Previous" }, { id: "right", label: "Split right" }, { id: "below", label: "Split below" },
  { id: "pane", label: "Other pane" }, { id: "zoom", label: "Zoom pane" }, { id: "scroll", label: "Scroll back" }, { id: "leave", label: "Leave running" },
];
export function tmuxSteps(id: TmuxId, setup: PcSetup): Step[] {
  if (id === "join") {
    // On Windows tmux lives inside WSL.
    return strokeSteps(typeStrokes(`${setup.os === "windows" ? "wsl " : ""}tmux new -A -s main\n`, setup).strokes);
  }
  return [{ strokes: [...typeStrokes("b", setup, ["ctrl"]).strokes, ...typeStrokes(TMUX[id], setup).strokes] }];
}
