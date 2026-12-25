// Saved ways to start a tool on the PC ("Keep it running"): the editor's rules.
// Same rules as the phone screen mobile/app/pc-keep.tsx and
// mobile/src/lib/boxRecipes.ts, and as the box itself checks them
// (desktop/agent/box_ai.go). Yaver starts the owner's own tools; it has none.
//
// Pure, no imports besides types: tested by lib/boxPresets.test.ts.
//
// The one rule that matters most: a way to start a tool WITHOUT permission
// questions (or a command typed as it is) is kept only after a yes that shows
// exactly what the box will type. The exact line comes from the box, never
// from this page. The same yes is asked before such an entry is set to start
// by itself after the PC comes on, because nobody is asked at that moment.

import type { AiPreset, YesNo } from "./boxMore.ts";

export type AiToolFull = { id: string; label: string; desktop: boolean; canSkip: boolean; canRemote: boolean };

export const MAX_PRESETS = 12;
export const EMPTY_PRESET: AiPreset = { id: "", label: "", tool: "claude", where: "terminal" };

const NAME_OK = /^[A-Za-z0-9_-]{1,40}$/;
// A folder: no quotes, no $, no backtick, nothing a shell would act on.
const DIR_OK = /^[A-Za-z0-9 _.,~:/\\()+@-]{1,200}$/;

/** The tools as the box lists them. Rows it could not have made are dropped. */
export function toolsFromReply(raw: unknown): AiToolFull[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t): t is Record<string, unknown> => Boolean(t) && typeof t === "object" && typeof (t as Record<string, unknown>).id === "string" && (t as Record<string, unknown>).id !== "")
    .map((t) => ({
      id: String(t.id), label: typeof t.label === "string" && t.label ? t.label : String(t.id),
      desktop: t.desktop === true, canSkip: t.canSkip === true, canRemote: t.canRemote === true,
    }));
}

/** A short id from a name: "Claude, remote" -> "claude-remote". */
export function presetId(label: string, taken: readonly string[] = []): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "preset";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

/** Another tool chosen: options that tool does not have are switched off. */
export function withTool(d: AiPreset, t: AiToolFull): AiPreset {
  const remote = Boolean(d.remote) && t.canRemote;
  return { ...d, tool: t.id, where: "terminal", custom: undefined, skip: Boolean(d.skip) && t.canSkip, remote, name: remote ? d.name : "" };
}

/** The desktop program has no other options. */
export function withDesktop(d: AiPreset, on: boolean): AiPreset {
  return on ? { ...d, where: "desktop", skip: false, remote: false, name: "", dir: "" } : { ...d, where: "terminal" };
}

export function withRemote(d: AiPreset, on: boolean, boxName: string): AiPreset {
  return { ...d, remote: on, name: on ? d.name || presetId(boxName) : "" };
}

/** Why this cannot be saved yet, as a sentence. "" = it can. */
export function draftProblem(d: AiPreset, tools: readonly AiToolFull[], presets: readonly AiPreset[]): string {
  const label = d.label.trim();
  if (!label) return "Give it a name.";
  if (label.length > 40) return "The name can have 40 characters at most.";
  if (!d.id && presets.length >= MAX_PRESETS) return "The box keeps twelve ways to start a tool at most. Remove one first.";
  if (d.tool !== "custom") {
    const tool = tools.find((t) => t.id === d.tool);
    if (!tool) return "Choose a tool.";
    if (d.where === "desktop" && !tool.desktop) return `${tool.label} has no desktop program the box can open.`;
    if (d.skip && !tool.canSkip) return `${tool.label} has no way to start without permission questions.`;
    if (d.remote && !tool.canRemote) return `${tool.label} cannot be continued from its own app.`;
  }
  if (d.remote && !NAME_OK.test(d.name ?? "")) return "The name shown in the tool's own app: letters, digits, - or _, 40 at most.";
  if (d.where === "terminal" && d.dir && !DIR_OK.test(d.dir)) return "The folder has characters the box will not type. Use letters, digits, spaces and / \\ . _ - only.";
  return "";
}

/** The entry as it is sent, and the whole list with it in place. */
export function savedList(presets: readonly AiPreset[], d: AiPreset): { one: AiPreset; list: AiPreset[] } {
  const label = d.label.trim();
  const one: AiPreset = { ...d, label, id: d.id || presetId(label, presets.map((p) => p.id)) };
  one.dir = one.where === "terminal" ? (one.dir ?? "").trim() : "";
  if (!one.dir) delete one.dir;
  if (!one.remote) { delete one.remote; delete one.name; }
  if (!one.skip) delete one.skip;
  if (one.tool !== "custom") delete one.custom;
  return { one, list: d.id ? presets.map((p) => (p.id === one.id ? one : p)) : [...presets, one] };
}

export const startIdOf = (id: string) => `ai:${id}`;

/** True when a yes that shows the exact line is needed before this is kept or set to start by itself. */
export function needsYes(p: Pick<AiPreset, "skip" | "tool">): boolean {
  return p.skip === true || p.tool === "custom";
}

const RISK = "It starts without permission questions: it can change and delete files on the PC without asking.";
const AS_IS = "The box types this command as it is.";

/** The yes before such an entry is kept. null = the box did not say what it would type: nothing to agree to. */
export function keepQuestion(p: AiPreset, command: unknown): YesNo | null {
  const typed = typeof command === "string" ? command.trim() : "";
  if (!typed) return null;
  return {
    title: `Keep ${p.label}?`,
    warn: `${p.skip ? RISK : AS_IS} Every time it is started, the box opens a terminal on the PC and types exactly this.`,
    typed, yes: "Keep it",
  };
}

/** The yes before such an entry starts by itself after the PC comes on. */
export function autoStartQuestion(p: AiPreset, command: unknown): YesNo | null {
  const typed = typeof command === "string" ? command.trim() : "";
  if (!typed) return null;
  return {
    title: `Start ${p.label} by itself?`,
    warn: `After the PC comes on, the box types this without asking you again. ${p.skip ? RISK : AS_IS}`,
    typed, yes: "Start it by itself",
  };
}

export const NOT_SAID = "The box did not say what it would type, so nothing was changed.";

export type PresetBox = {
  /** Replaces the whole list on the box. Typing nothing on the PC. */
  save: (list: AiPreset[]) => Promise<void>;
  /** Replaces "start after the PC comes on". */
  setStarts: (list: string[]) => Promise<void>;
  /** Asks the box what it would type for a saved entry. Types nothing. */
  command: (id: string) => Promise<unknown>;
  confirm: (q: YesNo) => Promise<boolean>;
};

export type SaveEnd = { kind: "saved"; one: AiPreset } | { kind: "undone"; message: string };

/**
 * Saves one entry. An entry that needs a yes is first taken out of "start by
 * itself", saved, and its exact line asked from the box; only a yes keeps it.
 * A no, or a box that does not say the line, puts everything back as it was.
 * If this page is closed in the middle, the entry is saved but never starts by
 * itself, and every start still asks with the exact line.
 */
export async function savePreset(presets: readonly AiPreset[], starts: readonly string[], draft: AiPreset, box: PresetBox): Promise<SaveEnd> {
  const { one, list } = savedList(presets, draft);
  if (!needsYes(one)) {
    await box.save(list);
    return { kind: "saved", one };
  }
  const sid = startIdOf(one.id);
  const wasAuto = starts.includes(sid);
  const back = async () => {
    await box.save([...presets]);
    if (wasAuto) await box.setStarts([...starts]);
  };
  if (wasAuto) await box.setStarts(starts.filter((s) => s !== sid));
  let question: YesNo | null = null;
  try {
    await box.save(list);
    question = keepQuestion(one, await box.command(one.id));
  } catch (e) {
    await back();
    throw e;
  }
  if (!question) {
    await back();
    return { kind: "undone", message: NOT_SAID };
  }
  if (!(await box.confirm(question))) {
    await back();
    return { kind: "undone", message: "" };
  }
  if (wasAuto) await box.setStarts([...starts]);
  return { kind: "saved", one };
}

/** Removes one entry, and takes it out of "start by itself". */
export async function removePreset(presets: readonly AiPreset[], starts: readonly string[], id: string, box: Pick<PresetBox, "save" | "setStarts">): Promise<void> {
  const sid = startIdOf(id);
  if (starts.includes(sid)) await box.setStarts(starts.filter((s) => s !== sid));
  await box.save(presets.filter((p) => p.id !== id));
}

/** Switches "start after the PC comes on" for one entry. Returns the new list, or null when nothing changed. */
export async function setAutoStart(
  starts: readonly string[], p: AiPreset, on: boolean, box: Pick<PresetBox, "setStarts" | "command" | "confirm">,
): Promise<{ starts: string[] | null; message: string }> {
  const sid = startIdOf(p.id);
  const rest = starts.filter((s) => s !== sid);
  if (on && needsYes(p)) {
    const question = autoStartQuestion(p, await box.command(p.id));
    if (!question) return { starts: null, message: NOT_SAID };
    if (!(await box.confirm(question))) return { starts: null, message: "" };
  }
  const next = on ? [...rest, sid] : rest;
  await box.setStarts(next);
  return { starts: next, message: "" };
}
