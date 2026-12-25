"use client";

// Keep it running: the box turns the PC back on and starts the owner's tools
// again, the way a person at its keyboard would. Owner only. The box does the
// work; this panel sets it. Ways to start a tool are added in the phone app.
// Same rules as the phone screen mobile/app/pc-keep.tsx.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  elapsedLabel, keepEvents, keepPcLine, presetLine, startId, startList, startQuestion,
  type AiPreset, type AiTool, type KeepUp,
} from "@/lib/boxMore";
import { asProblem } from "./boxWay";
import { Button, GRAY, RED, type Ask, type Question } from "./kit";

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

export default function KeepPanel({ ask, setQuestion, onClose }: {
  ask: Ask; setQuestion: (q: Question | null) => void; onClose: () => void;
}) {
  const [keep, setKeep] = useState<KeepUp | null>(null);
  const [presets, setPresets] = useState<AiPreset[]>([]);
  const [tools, setTools] = useState<AiTool[]>([]);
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
  useEffect(() => {
    void run("load", async () => {
      await loadKeep();
      const ai = await ask("/kvm/ai", { method: "GET" }, 10000);
      if (gone.current) return;
      setPresets(Array.isArray(ai?.presets) ? ai.presets : []);
      setTools(Array.isArray(ai?.tools) ? ai.tools : []);
    });
  }, [ask, loadKeep, run]);

  const change = (body: { keepOn?: boolean; signsIn?: boolean; start?: string[] }) => run("keep", async () => {
    await ask("/kvm/keepup", { method: "POST", body }, 15000);
    await loadKeep();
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
      {since ? <p role="status" aria-live="polite" className="mt-2 text-[15px]">The box is typing on the PC. {elapsedLabel(now - since)}</p> : null}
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
                onChange={(on) => { void change({ start: startList(starts, p, on) }); }} />
              <Button label={busy === `start:${p.id}` ? "Working…" : "Start now"} name={`Start ${p.label} now`} disabled={busy !== ""} onClick={() => { void start(p); }} />
            </li>
          ))}
        </ul>
      ) : null}
      {keep && !presets.length && busy !== "load" ? (
        <p className="mt-2 text-[15px]">No tool is set up to start on this PC yet. Add one in the Yaver app on your phone, under this box, “Keep it running”.</p>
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
