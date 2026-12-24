// What the box can type and read by itself: ready key sequences, the list of
// running programs, and whether the PC's picture is busy or still. The box
// does the work (desktop/agent/box_recipes.go); an app only asks.
// Pure types and helpers without React Native, so web, desktop and TV code can
// copy or share this file.

export type BoxPc = { os: "windows" | "mac" | "linux"; layout: string };

export type BoxRecipe = { id: string; label: string; group: "open" | "ai" | "check" | "tmux" | "system"; typed?: string };

export type BoxRun = {
  id: string; recipe: string; label: string; typed?: string;
  state: "" | "running" | "done" | "failed" | "stopped";
  step: number; steps: number; error?: string;
};

export type BoxScreen = {
  picture: boolean; kind: "none" | "black" | "bios" | "picture";
  activity?: "busy" | "idle"; idleSec?: number; busySec?: number;
};

export type BoxProcess = { pid: number; cpu: string; mem: string; name: string };
export type BoxProcessList = { system: BoxPc["os"]; cpuUnit: "s" | "%"; memUnit: "MB" | "%"; rows: BoxProcess[] };

/** Keeping the PC up: off until the owner switches it on. */
export type BoxKeepUpConfig = { keepOn: boolean; signsIn: boolean; start?: string[]; rest?: boolean };
export type BoxKeepUp = {
  config: BoxKeepUpConfig; pc: "on" | "off" | "unknown"; upSec?: number;
  /** False: add the power cable or the PC's network address first. */
  canOn: boolean; events: { at: number; what: string }[];
};

/** One request to the box: the caller supplies how (direct, relay, guest ticket). */
export type BoxAsk = (path: string, init: { method: "GET" | "POST" | "DELETE"; body?: unknown }, timeoutMs?: number) => Promise<any>;

export const boxRecipes = {
  pc: (ask: BoxAsk): Promise<{ pc: BoxPc; layouts: { id: string; label: string }[] }> => ask("/kvm/pc", { method: "GET" }),
  setPc: (ask: BoxAsk, pc: BoxPc) => ask("/kvm/pc", { method: "POST", body: pc }),
  screen: (ask: BoxAsk): Promise<BoxScreen> => ask("/kvm/screen", { method: "GET" }),
  list: (ask: BoxAsk): Promise<{ pc: BoxPc; recipes: BoxRecipe[]; run: BoxRun }> => ask("/kvm/recipes", { method: "GET" }),
  run: (ask: BoxAsk, recipe: string): Promise<{ run: BoxRun }> => ask("/kvm/run", { method: "POST", body: { recipe } }),
  type: (ask: BoxAsk, text: string): Promise<{ run: BoxRun }> => ask("/kvm/run", { method: "POST", body: { text } }),
  progress: (ask: BoxAsk): Promise<{ run: BoxRun }> => ask("/kvm/run", { method: "GET" }),
  stop: (ask: BoxAsk) => ask("/kvm/run", { method: "DELETE" }),
  keepUp: (ask: BoxAsk): Promise<BoxKeepUp> => ask("/kvm/keepup", { method: "GET" }),
  /** Owner only. Send just the fields that change. */
  setKeepUp: (ask: BoxAsk, change: Partial<Pick<BoxKeepUpConfig, "keepOn" | "signsIn" | "start">>) => ask("/kvm/keepup", { method: "POST", body: change }),
  /** Opens a terminal on the PC and reads the list back. Takes up to a minute. */
  processes: (ask: BoxAsk): Promise<BoxProcessList> => ask("/kvm/processes", { method: "POST", body: {} }, 95000),
  /** Without sure the box only answers the command it would type. */
  stopProcess: (ask: BoxAsk, pid: number, opts: { force?: boolean; sure?: boolean } = {}): Promise<{ typed: boolean; command: string }> =>
    ask("/kvm/processes/stop", { method: "POST", body: { pid, ...opts } }, 35000),
};

/** "Still for 12 min", "Busy for 40 s", or "" when there is no picture. */
export function activityLabel(s: BoxScreen): string {
  if (!s.picture || !s.activity) return "";
  const sec = s.activity === "idle" ? s.idleSec ?? 0 : s.busySec ?? 0;
  const span = sec >= 3600 ? `${Math.floor(sec / 3600)} h ${Math.floor((sec % 3600) / 60)} min` : sec >= 60 ? `${Math.floor(sec / 60)} min` : `${sec} s`;
  return s.activity === "idle" ? `Still for ${span}` : `Busy for ${span}`;
}

/** Follows a run until it ends. Returns the last state. */
export async function followRun(ask: BoxAsk, onStep?: (run: BoxRun) => void, everyMs = 500): Promise<BoxRun> {
  for (;;) {
    const { run } = await boxRecipes.progress(ask);
    onStep?.(run);
    if (run.state !== "running") return run;
    await new Promise((r) => setTimeout(r, everyMs));
  }
}
