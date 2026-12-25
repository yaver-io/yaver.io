// "What is running" on a PC: how the list the box read from the picture is
// shown and sorted, and the words of the yes/no question before a program is
// stopped. Pure, no React Native, so web, desktop and TV code can share it.
// The box does the work (desktop/agent/box_recipes.go); see boxRecipes.ts.

import type { BoxProcess, BoxProcessList, BoxRun } from "./boxRecipes.ts";

export type RunningSort = "cpu" | "mem" | "name";
export const RUNNING_SORTS: readonly { id: RunningSort; label: string }[] = [
  { id: "cpu", label: "Processor" }, { id: "mem", label: "Memory" }, { id: "name", label: "Name" },
];
export const nextSort = (now: RunningSort): RunningSort =>
  RUNNING_SORTS[(RUNNING_SORTS.findIndex((s) => s.id === now) + 1) % RUNNING_SORTS.length].id;

/** The box reads numbers from a picture, so a 0 can arrive as O and a 1 as l.
 *  "1.234,5" and "12,5" are read the way the PC wrote them. NaN = not a number. */
export function readNumber(text: string): number {
  let t = text.trim().replace(/[Oo@]/g, "0").replace(/[Il]/g, "1");
  if (!/^[0-9.,]+$/.test(t)) return NaN;
  const comma = t.lastIndexOf(","), dot = t.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) t = comma > dot ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
  else if (comma >= 0) t = t.replace(",", ".");
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
}

const shown = (text: string): string => {
  const n = readNumber(text);
  if (Number.isNaN(n)) return text.trim();
  return n >= 100 || Number.isInteger(n) ? String(Math.round(n)) : String(Math.round(n * 10) / 10);
};

export type RunningRow = { pid: number; name: string; cpu: string; mem: string; line: string; system: boolean };

/** Programs the PC itself needs. Stopping one can freeze or restart the PC. */
const SYSTEM_NAMES: Record<BoxProcessList["system"], readonly string[]> = {
  windows: ["system", "idle", "csrss", "wininit", "winlogon", "services", "lsass", "smss", "svchost", "dwm", "explorer", "registry", "fontdrvhost", "memory compression"],
  mac: ["kernel_task", "launchd", "windowserver", "loginwindow", "finder", "dock", "systemuiserver"],
  linux: ["systemd", "init", "kthreadd", "xorg", "xwayland", "gnome-shell", "plasmashell", "kwin_wayland", "kwin_x11", "gdm", "sddm", "dbus-daemon", "networkmanager"],
};
export function isSystemProgram(name: string, system: BoxProcessList["system"]): boolean {
  const n = name.trim().toLowerCase().replace(/\.exe$/, "");
  return (SYSTEM_NAMES[system] ?? []).includes(n);
}

/** "12 s of processor time · 340 MB memory" (Windows) or "3.2 % processor · 1.5 % memory". */
export function usageLine(p: BoxProcess, list: Pick<BoxProcessList, "cpuUnit" | "memUnit">): string {
  const cpu = list.cpuUnit === "s" ? `${shown(p.cpu)} s of processor time` : `${shown(p.cpu)} % processor`;
  return `${cpu} · ${shown(p.mem)} ${list.memUnit} memory`;
}

/** The rows to show. Rows the box could not read fully (no name, no number) are dropped,
 *  a number that is not one sorts last. The order of equal rows stays as the box sent it. */
export function runningRows(list: BoxProcessList, sort: RunningSort = "cpu"): RunningRow[] {
  const rows = (list.rows ?? [])
    .filter((p) => Number.isInteger(p.pid) && p.pid > 0 && typeof p.name === "string" && p.name.trim() !== "")
    .map((p, at) => ({ p, at, cpu: readNumber(String(p.cpu ?? "")), mem: readNumber(String(p.mem ?? "")) }));
  const big = (a: number, b: number) => (Number.isNaN(a) ? (Number.isNaN(b) ? 0 : 1) : Number.isNaN(b) ? -1 : b - a);
  rows.sort((a, b) => (sort === "name" ? a.p.name.trim().toLowerCase().localeCompare(b.p.name.trim().toLowerCase())
    : sort === "mem" ? big(a.mem, b.mem) : big(a.cpu, b.cpu)) || a.at - b.at);
  return rows.map(({ p }) => ({
    pid: p.pid, name: p.name.trim(), cpu: shown(String(p.cpu ?? "")), mem: shown(String(p.mem ?? "")),
    line: usageLine({ ...p, cpu: String(p.cpu ?? ""), mem: String(p.mem ?? "") }, list), system: isSystemProgram(p.name, list.system),
  }));
}

/** "0:07", "1:23": how long the phone has been waiting. */
export function elapsedLabel(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

/** What the screen says while the box reads the list. */
export function readingLines(elapsedMs: number, run?: Pick<BoxRun, "state" | "step" | "steps" | "typed"> | null): { title: string; text: string } {
  const step = run && run.state === "running" && run.steps > 0 ? `Step ${Math.min(Math.max(run.step, 1), run.steps)} of ${run.steps}. ` : "";
  const late = elapsedMs > 75_000 ? " This is taking longer than usual. Look at the PC's screen." : "";
  return {
    title: `Reading the list · ${elapsedLabel(elapsedMs)}`,
    text: `${step}The box opens a terminal on the PC, types one command and reads the answer from the picture. This takes up to a minute.${late}`,
  };
}

export type StopQuestion = { title: string; text: string; yes: string };

/** The yes/no question. `command` is exactly what the box answered it would type. */
export function stopQuestion(row: Pick<RunningRow, "name" | "pid" | "system">, command: string, force: boolean): StopQuestion {
  const parts = [
    `The box types this into the terminal it opened on the PC:\n\n${command}`,
    force ? `${row.name} is stopped at once and cannot save its work.` : `Unsaved work in ${row.name} may be lost.`,
  ];
  if (row.system) parts.push(`${row.name} is part of the PC's system. Stopping it can freeze or restart the PC.`);
  parts.push("If that terminal is closed or not in front, the text is typed somewhere else. Look at the PC's screen first.");
  return { title: `Stop ${row.name}?`, text: parts.join("\n\n"), yes: force ? "Force stop" : "Stop" };
}

/** The command the box will type must be for this program, or nothing is typed. */
export function commandIsFor(command: unknown, pid: number): command is string {
  return typeof command === "string" && command.trim() !== "" && new RegExp(`(^|[^0-9])${pid}([^0-9]|$)`).test(command);
}

/** What the screen says after the box typed the command. */
export const stoppedNote = (name: string, command: string) =>
  `The box typed: ${command}\nRead the list again to see whether ${name} is gone.`;
