// Pure rules for the rest of the web PC pages: the full key list, the list of
// running programs, "Keep it running", and PCs somebody else shared with me.
// No DOM and no React, so it runs under `node --experimental-strip-types --test`.
//
// The wording and the box protocol mirror the phone: mobile/src/lib/boxRecipes.ts,
// pcRescue.ts and boxAccess.ts. web/ and mobile/ have no shared build.

// ── Keys ────────────────────────────────────────────────────────────────────

/** Every key the "More keys" row offers, for PCs that only listen to keys
 *  (BIOS, boot menu) and for keyboards that lack some of them. */
export const MORE_KEYS: readonly { key: string; label: string }[] = [
  ...Array.from({ length: 12 }, (_, i) => ({ key: `f${i + 1}`, label: `F${i + 1}` })),
  { key: "up", label: "↑" }, { key: "down", label: "↓" }, { key: "left", label: "←" }, { key: "right", label: "→" },
  { key: "enter", label: "Enter" }, { key: "tab", label: "Tab" }, { key: "space", label: "Space" }, { key: "backspace", label: "⌫" },
  { key: "home", label: "Home" }, { key: "end", label: "End" }, { key: "pageup", label: "PgUp" }, { key: "pagedown", label: "PgDn" },
  { key: "insert", label: "Ins" }, { key: "printscreen", label: "PrtSc" }, { key: "menu", label: "Menu" }, { key: "capslock", label: "Caps" },
];

/** Spoken name of a key button whose label is only a sign. */
export function keySpoken(key: string, label: string): string {
  const names: Record<string, string> = { up: "Arrow up", down: "Arrow down", left: "Arrow left", right: "Arrow right", backspace: "Backspace" };
  return names[key] ?? label;
}

// ── Waiting ─────────────────────────────────────────────────────────────────

/** "0:07", "1:15". Shown while the box works, so a wait is never silent. */
export function elapsedLabel(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

// ── What is running ─────────────────────────────────────────────────────────

export type BoxProcess = { pid: number; cpu: string; mem: string; name: string };
export type BoxProcessList = { system: "windows" | "mac" | "linux"; cpuUnit: "s" | "%"; memUnit: "MB" | "%"; rows: BoxProcess[] };

/** The box reads the list from the PC's picture; it can take this long. */
export const PROCESS_LIST_MS = 95_000;
export const PROCESS_STOP_MS = 35_000;

/** Only rows that can be shown and stopped: a real number and a name. */
export function processRows(reply: unknown): BoxProcess[] {
  const rows = (reply && typeof reply === "object" ? (reply as { rows?: unknown }).rows : null);
  if (!Array.isArray(rows)) return [];
  const out: BoxProcess[] = [];
  for (const r of rows) {
    const row = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const pid = Number(row.pid);
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!Number.isInteger(pid) || pid <= 0 || pid > 9_999_999 || !name) continue;
    out.push({ pid, name, cpu: String(row.cpu ?? ""), mem: String(row.mem ?? "") });
  }
  return out;
}

export function processHeads(list: Pick<BoxProcessList, "cpuUnit" | "memUnit">): { cpu: string; mem: string } {
  return {
    cpu: list.cpuUnit === "s" ? "Processor time (s)" : "Processor (%)",
    mem: list.memUnit === "MB" ? "Memory (MB)" : "Memory (%)",
  };
}

export type YesNo = { title: string; warn: string; typed?: string; yes: string };

/** The question before a program is stopped. `command` is what the box said it
 *  would type; with no command there is nothing to agree to. */
export function stopQuestion(row: BoxProcess, command: unknown, force: boolean): YesNo | null {
  const typed = typeof command === "string" ? command.trim() : "";
  if (!typed) return null;
  return {
    title: `Stop ${row.name}?`,
    warn: force
      ? "The box types this on the PC and presses Enter. The program closes at once. Unsaved work in it is lost."
      : "The box types this on the PC and presses Enter. Unsaved work in the program may be lost.",
    typed,
    yes: force ? "Force stop" : "Stop it",
  };
}

// ── Keep it running ─────────────────────────────────────────────────────────

export type KeepUpConfig = { keepOn: boolean; signsIn: boolean; start?: string[]; rest?: boolean };
export type KeepUp = {
  config: KeepUpConfig; pc: "on" | "off" | "unknown"; upSec?: number;
  /** False: the box has no way to turn this PC on yet. */
  canOn: boolean; events: { at: number; what: string }[];
};
export type AiPreset = {
  id: string; label: string; tool: string; where: "terminal" | "desktop";
  skip?: boolean; remote?: boolean; name?: string; dir?: string; custom?: string;
};
export type AiTool = { id: string; label: string };

export function keepPcLine(keep: Pick<KeepUp, "pc" | "upSec">): string {
  if (keep.pc === "off") return "The PC is off.";
  if (keep.pc !== "on") return "The box can't see whether the PC is on.";
  const sec = keep.upSec ?? 0;
  if (sec <= 0) return "The PC is on.";
  const span = sec >= 86400 ? `${Math.floor(sec / 86400)} days` : sec >= 3600 ? `${Math.floor(sec / 3600)} h` : `${Math.max(1, Math.floor(sec / 60))} min`;
  return `The PC is on, for ${span}.`;
}

/** The id the box keeps under "start after the PC comes on". */
export const startId = (preset: Pick<AiPreset, "id">) => `ai:${preset.id}`;

/** The new "start after the PC comes on" list after one switch changed. */
export function startList(now: readonly string[] | undefined, preset: Pick<AiPreset, "id">, on: boolean): string[] {
  const id = startId(preset);
  const rest = (now ?? []).filter((s) => s !== id);
  return on ? [...rest, id] : rest;
}

/** One line under a saved way to start a tool. */
export function presetLine(p: AiPreset, tools: readonly AiTool[]): string {
  if (p.tool === "custom") return p.custom ?? "";
  const tool = tools.find((t) => t.id === p.tool)?.label ?? p.tool;
  const parts = [p.where === "desktop" ? `${tool} desktop program` : `${tool} in a terminal`];
  if (p.remote) parts.push(`remote as ${p.name}`);
  if (p.skip) parts.push("no permission questions");
  if (p.dir) parts.push(p.dir);
  return parts.join(" · ");
}

/** The question before the box starts a tool on the PC. */
export function startQuestion(p: AiPreset, command: unknown): YesNo {
  const typed = typeof command === "string" ? command.trim() : "";
  const how = p.where === "terminal" && typed ? "The box opens a terminal on the PC and types this." : "The box opens the program through the PC's search.";
  const more = p.skip ? " It starts without permission questions: it can change and delete files on the PC without asking."
    : p.tool === "custom" ? " The box types this command as it is." : "";
  return { title: `Start ${p.label}?`, warn: how + more, typed: p.where === "terminal" && typed ? typed : undefined, yes: "Start" };
}

/** The last few things the box did by itself, newest first. */
export function keepEvents(keep: Pick<KeepUp, "events"> | null, count = 5): { at: number; what: string }[] {
  return [...(keep?.events ?? [])].slice(-count).reverse();
}

// ── PCs shared with me ──────────────────────────────────────────────────────

export type SharedBox = { shareId: string; deviceId: string; name: string; owner: string; online: boolean };
export type Invitation = { id: string; name: string; owner: string };

const FRESH_MS = 3 * 60_000;
/** Same rule as for own boxes: a recent sign of life, or a live line to our servers. */
export function boxOnline(
  b: { isOnline?: boolean; lastHeartbeat?: number; relayConnected?: boolean; lastTunnelEvent?: { online?: boolean } | null }, now: number,
): boolean {
  return Boolean(b.relayConnected || b.lastTunnelEvent?.online || (b.isOnline && now - (b.lastHeartbeat ?? 0) < FRESH_MS));
}

const text = (v: unknown, fallback: string) => (typeof v === "string" && v.trim() ? v.trim() : fallback);

/** What our server answers to "which PCs are shared with me". */
export function sharedFromReply(reply: unknown, now: number): { boxes: SharedBox[]; invitations: Invitation[] } {
  const r = (reply && typeof reply === "object" ? reply : {}) as { boxes?: unknown; invitations?: unknown };
  const boxes: SharedBox[] = [];
  for (const b of Array.isArray(r.boxes) ? r.boxes : []) {
    if (!b || typeof b !== "object" || typeof b.deviceId !== "string" || !b.deviceId || typeof b.shareId !== "string") continue;
    boxes.push({ shareId: b.shareId, deviceId: b.deviceId, name: text(b.name, "PC"), owner: text(b.owner, "the owner"), online: boxOnline(b, now) });
  }
  const invitations: Invitation[] = [];
  for (const i of Array.isArray(r.invitations) ? r.invitations : []) {
    if (!i || typeof i !== "object" || typeof i.id !== "string" || !i.id) continue;
    invitations.push({ id: i.id, name: text(i.name, "PC"), owner: text(i.owner, "The owner") });
  }
  return { boxes, invitations };
}

const ACCESS: Record<string, string> = {
  NOT_YOUR_BOX: "Only the owner of this box can do that.",
  NO_INVITATION: "This invitation is no longer open.",
  NO_ACCESS: "You no longer have access to this PC.",
  SIGNED_OUT: "Sign in again.",
};
export const ACCESS_OFFLINE = "No connection. Check this computer's internet and try again.";

/** The sentence for a refusal from our server. */
export function accessMessage(code: unknown): string {
  return (typeof code === "string" && ACCESS[code]) || ACCESS_OFFLINE;
}

/** What a browser may ask our server about shared PCs. Sharing a box with
 *  somebody is done in the phone app. */
export const SHARED_ASKS = ["for_me", "accept", "unshare", "ticket"] as const;
export type SharedAsk = (typeof SHARED_ASKS)[number];

/** The body sent on to our server, or null when the request is not one of the
 *  four above. Nothing else of the caller's body is passed on. */
export function sharedAskBody(body: unknown): { do: SharedAsk; id?: string; deviceId?: string } | null {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const what = SHARED_ASKS.find((a) => a === b.do);
  if (!what) return null;
  const short = (v: unknown) => (typeof v === "string" && v && v.length <= 128 ? v : undefined);
  if (what === "for_me") return { do: what };
  if (what === "ticket") { const deviceId = short(b.deviceId); return deviceId ? { do: what, deviceId } : null; }
  const id = short(b.id);
  return id ? { do: what, id } : null;
}

/** A guest's pass for one box is renewed this long before it ends. */
export const TICKET_RENEW_MS = 10 * 60_000;
export function ticketNeedsRenewal(until: number, now: number): boolean {
  return !(until - now >= TICKET_RENEW_MS);
}
