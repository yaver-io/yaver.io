"use client";

// Keep it running: the box turns the PC back on and starts the owner's tools
// again, the way a person at its keyboard would. Owner only. The box does the
// work; this panel sets it, and adds, changes and removes the saved ways to
// start a tool. Same rules as the phone screen mobile/app/pc-keep.tsx; the
// editor's rules and its yes/no questions are in lib/boxPresets.ts.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  PROCESS_LIST_MS, elapsedLabel, keepEvents, keepPcLine, presetLine, startId, startQuestion,
  type AiPreset, type KeepUp,
} from "@/lib/boxMore";
import {
  EMPTY_PRESET, draftProblem, removePreset, savePreset, setAutoStart, toolsFromReply, withDesktop, withRemote, withTool,
  type AiToolFull, type PresetBox,
} from "@/lib/boxPresets";
import { asProblem } from "./boxWay";
import { Button, GRAY, INK, PanelQuestion, RED, useConfirm, type Ask, type Question } from "./kit";

const RUN_MAX_MS = 200_000; // the box itself gives up after three minutes
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function Switch({ label, text, on, disabled, onChange }: { label: string; text?: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex min-h-[40px] items-center gap-3 py-1 text-[15px]">
      <input type="checkbox" className="h-5 w-5" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span><span className="font-semibold">{label}</span>{text ? <span> · {text}</span> : null}</span>
    </label>
  );
}

function TextField({ label, value, onChange, mono }: { label: string; value: string; onChange: (v: string) => void; mono?: boolean }) {
  return (
    <label className="mt-2 block text-[15px] font-semibold">
      {label}
      <input type="text" value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} autoComplete="off"
        className={`mt-1 block w-full max-w-[520px] rounded-lg border px-3 py-2 text-[15px] font-normal outline-none ${mono ? "font-mono" : ""}`}
        style={{ borderColor: GRAY, color: INK, backgroundColor: "#fff" }} />
    </label>
  );
}

export default function KeepPanel({ ask, setQuestion, onClose, pcName }: {
  ask: Ask; setQuestion: (q: Question | null) => void; onClose: () => void; pcName: string;
}) {
  const [keep, setKeep] = useState<KeepUp | null>(null);
  const [presets, setPresets] = useState<AiPreset[]>([]);
  const [tools, setTools] = useState<AiToolFull[]>([]);
  const [found, setFound] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<AiPreset | null>(null);
  const { pending, confirm } = useConfirm();
  const [busy, setBusy] = useState("load");
  const [since, setSince] = useState(0);
  const [now, setNow] = useState(0);
  const [problem, setProblem] = useState("");
  const [note, setNote] = useState("");
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);

  useEffect(() => {
    if (!since) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [since]);

  const run = useCallback(async (what: string, work: () => Promise<void>) => {
    setBusy(what); setProblem(""); setNote("");
    try { await work(); } catch (e) { if (!gone.current) setProblem(asProblem(e).message); }
    if (!gone.current) setBusy("");
  }, []);

  const loadKeep = useCallback(async () => {
    const k = await ask("/kvm/keepup", { method: "GET" }, 10000);
    if (!gone.current) setKeep({ config: k?.config ?? { keepOn: false, signsIn: false }, pc: k?.pc ?? "unknown", upSec: k?.upSec, canOn: Boolean(k?.canOn), events: Array.isArray(k?.events) ? k.events : [] });
  }, [ask]);
  const loadAi = useCallback(async () => {
    const ai = await ask("/kvm/ai", { method: "GET" }, 10000);
    if (gone.current) return;
    setPresets(Array.isArray(ai?.presets) ? ai.presets : []);
    setTools(toolsFromReply(ai?.tools));
    setFound(ai?.found && typeof ai.found === "object" ? ai.found : {});
  }, [ask]);
  useEffect(() => {
    void run("load", async () => { await loadKeep(); await loadAi(); });
  }, [loadAi, loadKeep, run]);

  const change = (body: { keepOn?: boolean; signsIn?: boolean; start?: string[] }) => run("keep", async () => {
    await ask("/kvm/keepup", { method: "POST", body }, 15000);
    await loadKeep();
  });

  // What the editor may do at the box. None of these types anything on the PC.
  const box: PresetBox = {
    save: async (list) => { await ask("/kvm/ai", { method: "POST", body: { presets: list } }, 15000); },
    setStarts: async (list) => { await ask("/kvm/keepup", { method: "POST", body: { start: list } }, 15000); },
    command: async (id) => (await ask("/kvm/ai/start", { method: "POST", body: { preset: id, sure: false } }, 15000))?.command,
    confirm,
  };
  const again = async () => { await loadAi().catch(() => {}); await loadKeep().catch(() => {}); };

  const save = (d: AiPreset) => run("save", async () => {
    try {
      const end = await savePreset(presets, keep?.config.start ?? [], d, box);
      if (gone.current) return;
      if (end.kind === "saved") setDraft(null);
      else if (end.message) setProblem(end.message);
    } finally {
      // Whatever happened, show the list as the box has it now.
      if (!gone.current) await again();
    }
  });
  const remove = (id: string) => run("remove", async () => {
    try { await removePreset(presets, keep?.config.start ?? [], id, box); if (!gone.current) setDraft(null); } finally { if (!gone.current) await again(); }
  });
  const autoStart = (p: AiPreset, on: boolean) => run("keep", async () => {
    try {
      const end = await setAutoStart(keep?.config.start ?? [], p, on, box);
      if (!gone.current && end.message) setProblem(end.message);
    } finally { if (!gone.current) await loadKeep().catch(() => {}); }
  });
  const find = () => run("find", async () => {
    setSince(Date.now());
    try {
      const reply = await ask("/kvm/ai/find", { method: "POST", body: {} }, PROCESS_LIST_MS);
      if (gone.current) return;
      const got: Record<string, string> = reply?.found && typeof reply.found === "object" ? reply.found : {};
      setFound(got);
      const names = Object.keys(got);
      setNote(names.length ? `Found: ${names.join(", ")}.` : "No tool answered in the PC's terminal.");
    } finally { if (!gone.current) setSince(0); }
  });

  const start = (p: AiPreset) => run(`start:${p.id}`, async () => {
    // First only ask what the box would type.
    const plan = await ask("/kvm/ai/start", { method: "POST", body: { preset: p.id, sure: false } }, 15000);
    if (gone.current) return;
    setQuestion({
      ...startQuestion(p, plan?.command),
      run: () => {
        void run(`start:${p.id}`, async () => {
          setSince(Date.now());
          try {
            await ask("/kvm/ai/start", { method: "POST", body: { preset: p.id, sure: true } }, 15000);
            const until = Date.now() + RUN_MAX_MS;
            for (;;) {
              const { run: state } = await ask("/kvm/run", { method: "GET" }, 10000);
              if (gone.current) return;
              if (state?.state !== "running") {
                if (state?.state !== "done") throw new Error("stopped");
                break;
              }
              if (Date.now() > until) throw new Error("late");
              await sleep(700);
            }
            setNote(p.remote ? `Started. Open the tool's own app and look for "${p.name}".` : "Started. Look at the PC's screen.");
          } catch (e) {
            if (e instanceof Error && (e.message === "stopped" || e.message === "late")) {
              if (!gone.current) setProblem("The box stopped before it finished. Look at the PC's screen.");
              return;
            }
            throw e;
          } finally {
            if (!gone.current) setSince(0);
          }
        });
      },
    });
  });

  const starts = keep?.config.start ?? [];
  const events = keepEvents(keep);
  return (
    <div className="max-h-[45dvh] overflow-y-auto border-t px-3 py-3" style={{ borderColor: GRAY, backgroundColor: "#fff" }}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-2 text-base font-bold">Keep it running</span>
        <span className="min-w-0 flex-1 text-[15px]">{keep ? keepPcLine(keep) : busy === "load" ? "Asking the box…" : ""}</span>
        <Button label="Close" onClick={onClose} />
      </div>
      {problem ? <p role="alert" className="mt-2 text-[15px] font-semibold" style={{ color: RED }}>{problem}</p> : null}
      {note ? <p role="status" className="mt-2 text-[15px] font-semibold">{note}</p> : null}
      {since ? <p role="status" aria-live="polite" className="mt-2 text-[15px]">{busy === "find" ? "The box opens a terminal on the PC and looks for the tools. This takes up to a minute." : "The box is typing on the PC."} {elapsedLabel(now - since)}</p> : null}
      {pending ? <PanelQuestion ask={pending} /> : null}
      {draft ? (() => {
        const tool = tools.find((t) => t.id === draft.tool);
        const why = draftProblem(draft, tools, presets);
        return (
          <div className="mt-2 border-t pt-2" style={{ borderColor: GRAY }}>
            <div className="text-base font-bold">{draft.id ? `Change ${draft.label || "this"}` : "New way to start a tool"}</div>
            <div className="mt-2 flex flex-wrap items-center gap-2" role="group" aria-label="Tool">
              {tools.map((t) => (
                <Button key={t.id} label={t.label} name={found[t.id] ? `${t.label}, found on the PC` : t.label} pressed={draft.tool === t.id}
                  disabled={busy !== ""} onClick={() => setDraft(withTool(draft, t))} />
              ))}
            </div>
            {tool && found[tool.id] ? <div className="mt-1 break-all font-mono text-[14px]">Found: {found[tool.id]}</div> : null}
            {draft.tool === "custom" ? <div className="mt-1 break-all font-mono text-[14px]">{draft.custom}</div> : null}
            <TextField label="Name" value={draft.label} onChange={(label) => setDraft({ ...draft, label })} />
            {tool?.desktop ? <Switch label="Desktop program" text="not in a terminal, no other options" on={draft.where === "desktop"} disabled={busy !== ""}
              onChange={(on) => setDraft(withDesktop(draft, on))} /> : null}
            {draft.where === "terminal" && tool?.canRemote ? <Switch label="Use it from your phone" text={`continue in ${tool.label}'s own app`} on={Boolean(draft.remote)} disabled={busy !== ""}
              onChange={(on) => setDraft(withRemote(draft, on, pcName))} /> : null}
            {draft.where === "terminal" && tool?.canSkip ? <Switch label="No permission questions" text="it can change and delete files on the PC without asking" on={Boolean(draft.skip)} disabled={busy !== ""}
              onChange={(skip) => setDraft({ ...draft, skip })} /> : null}
            {draft.remote ? <TextField label="Name shown in the tool's own app (letters, digits, - or _)" value={draft.name ?? ""} mono onChange={(name) => setDraft({ ...draft, name })} /> : null}
            {draft.where === "terminal" ? <TextField label="Folder on the PC (optional)" value={draft.dir ?? ""} mono onChange={(dir) => setDraft({ ...draft, dir })} /> : null}
            {why && draft.label.trim() ? <p className="mt-2 text-[15px]">{why}</p> : null}
            {draft.skip ? <p className="mt-2 text-[15px]">Before this is kept, you see exactly what the box will type, and say yes or no.</p> : null}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button label={busy === "save" ? "Working…" : "Save"} kind="main" disabled={busy !== "" || why !== ""} onClick={() => { void save(draft); }} />
              <Button label="Cancel" disabled={busy !== ""} onClick={() => { setProblem(""); setDraft(null); }} />
              {draft.id ? <Button label={busy === "remove" ? "Working…" : "Remove"} name={`Remove ${draft.label}`} kind="danger" disabled={busy !== ""} onClick={() => { void remove(draft.id); }} /> : null}
            </div>
          </div>
        );
      })() : null}
      {keep ? (
        <div className="mt-2">
          <Switch label="Turn the PC back on" text={keep.canOn ? "when it goes off by itself" : "set up “Turning the PC on” in the phone app first"}
            on={keep.config.keepOn} disabled={!keep.canOn || busy !== ""} onChange={(keepOn) => { void change({ keepOn }); }} />
          <Switch label="The PC signs in by itself" text="needed to start tools after it comes on"
            on={keep.config.signsIn} disabled={busy !== ""} onChange={(signsIn) => { void change({ signsIn }); }} />
        </div>
      ) : null}
      {keep && presets.length ? (
        <ul className="mt-2">
          {presets.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 border-t py-2" style={{ borderColor: GRAY }}>
              <div className="min-w-[200px] flex-1">
                <div className="text-[15px] font-semibold">{p.label}</div>
                <div className="break-all font-mono text-[14px]">{presetLine(p, tools)}</div>
              </div>
              <Switch label="Start after the PC comes on" on={starts.includes(startId(p))} disabled={busy !== ""}
                onChange={(on) => { void autoStart(p, on); }} />
              <Button label="Change" name={`Change ${p.label}`} disabled={busy !== ""} onClick={() => { setProblem(""); setNote(""); setDraft(p); }} />
              <Button label={busy === `start:${p.id}` ? "Working…" : "Start now"} name={`Start ${p.label} now`} disabled={busy !== ""} onClick={() => { void start(p); }} />
            </li>
          ))}
        </ul>
      ) : null}
      {keep && !presets.length && busy !== "load" && !draft ? (
        <p className="mt-2 text-[15px]">No tool is set up to start on this PC yet.</p>
      ) : null}
      {keep && tools.length && !draft ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button label="Add a way to start a tool" kind="main" disabled={busy !== ""} onClick={() => { setProblem(""); setNote(""); setDraft(EMPTY_PRESET); }} />
          <Button label={busy === "find" ? "Looking…" : "Look for tools on the PC"} disabled={busy !== ""} onClick={() => { void find(); }} />
        </div>
      ) : null}
      {events.length ? (
        <div className="mt-3 border-t pt-2" style={{ borderColor: GRAY }}>
          <div className="text-[15px] font-semibold">What the box did</div>
          <ul className="text-[15px]">
            {events.map((e) => <li key={`${e.at}${e.what}`}>{new Date(e.at * 1000).toLocaleString()} · {e.what}</li>)}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
