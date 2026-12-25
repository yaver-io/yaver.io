"use client";

// What is running on the PC. The box opens a terminal on the PC, prints the
// list and reads it back from the picture, which can take a minute: the wait
// shows its time. Stopping a program first asks the box for the exact command,
// shows it in a yes/no question, and only then lets the box type it.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  PROCESS_LIST_MS, PROCESS_STOP_MS, elapsedLabel, processHeads, processRows, stopQuestion,
  type BoxProcess, type BoxProcessList,
} from "@/lib/boxMore";
import { asProblem } from "./boxWay";
import { Button, GRAY, RED, type Ask, type Question } from "./kit";

export default function RunningPanel({ ask, setQuestion, onClose }: {
  ask: Ask; setQuestion: (q: Question | null) => void; onClose: () => void;
}) {
  const [list, setList] = useState<(BoxProcessList & { rows: BoxProcess[] }) | null>(null);
  const [since, setSince] = useState(0); // when the box started reading; 0 = not reading
  const [now, setNow] = useState(0);
  const [busyPid, setBusyPid] = useState(0);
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

  const read = useCallback(async () => {
    setProblem(""); setNote("");
    setSince(Date.now());
    try {
      const reply = await ask("/kvm/processes", { method: "POST", body: {} }, PROCESS_LIST_MS);
      if (gone.current) return;
      setList({ system: reply?.system, cpuUnit: reply?.cpuUnit === "s" ? "s" : "%", memUnit: reply?.memUnit === "MB" ? "MB" : "%", rows: processRows(reply) });
    } catch (e) {
      if (!gone.current) setProblem(asProblem(e).message);
    } finally {
      if (!gone.current) setSince(0);
    }
  }, [ask]);

  const stop = useCallback(async (row: BoxProcess, force: boolean) => {
    setProblem(""); setNote("");
    setBusyPid(row.pid);
    try {
      // First only ask what the box would type.
      const plan = await ask("/kvm/processes/stop", { method: "POST", body: { pid: row.pid, force } }, 15000);
      if (gone.current) return;
      const question = stopQuestion(row, plan?.command, force);
      if (!question) { setProblem("The box did not say what it would type, so nothing was sent."); return; }
      setQuestion({
        ...question,
        run: () => {
          setBusyPid(row.pid);
          ask("/kvm/processes/stop", { method: "POST", body: { pid: row.pid, force, sure: true } }, PROCESS_STOP_MS)
            .then(() => { if (!gone.current) setNote(`The box typed the command for ${row.name}. Read the list again to check.`); })
            .catch((e) => { if (!gone.current) setProblem(asProblem(e).message); })
            .finally(() => { if (!gone.current) setBusyPid(0); });
        },
      });
    } catch (e) {
      if (!gone.current) setProblem(asProblem(e).message);
    } finally {
      if (!gone.current) setBusyPid(0);
    }
  }, [ask, setQuestion]);

  const reading = since > 0;
  const heads = list ? processHeads(list) : null;
  return (
    <div className="max-h-[45dvh] overflow-y-auto border-t px-3 py-3" style={{ borderColor: GRAY, backgroundColor: "#fff" }}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-2 text-base font-bold">What is running</span>
        <Button label={reading ? "Reading…" : list ? "Read again" : "Read the list"} kind="main" disabled={reading || busyPid > 0} onClick={() => { void read(); }} />
        <Button label="Close" onClick={onClose} />
      </div>
      <p role="status" aria-live="polite" className="mt-2 text-[15px]">
        {reading
          ? `The box opens a terminal on the PC, prints the list and reads it from the picture. This takes up to a minute. ${elapsedLabel(now - since)}`
          : list ? "" : "The box opens a terminal on the PC and types a command to print the list. You see it on the PC's screen."}
      </p>
      {problem ? <p role="alert" className="mt-2 text-[15px] font-semibold" style={{ color: RED }}>{problem}</p> : null}
      {note ? <p role="status" className="mt-2 text-[15px] font-semibold">{note}</p> : null}
      {list && heads ? (
        <table className="mt-3 w-full text-left text-[15px]">
          <thead>
            <tr className="border-b" style={{ borderColor: GRAY }}>
              <th className="py-2 pr-3 font-semibold">Program</th>
              <th className="py-2 pr-3 font-semibold">Number</th>
              <th className="py-2 pr-3 font-semibold">{heads.cpu}</th>
              <th className="py-2 pr-3 font-semibold">{heads.mem}</th>
              <th className="py-2 font-semibold"><span className="sr-only">Stop</span></th>
            </tr>
          </thead>
          <tbody>
            {list.rows.map((row) => (
              <tr key={row.pid} className="border-b" style={{ borderColor: GRAY }}>
                <td className="max-w-[280px] truncate py-2 pr-3 font-mono">{row.name}</td>
                <td className="py-2 pr-3 font-mono">{row.pid}</td>
                <td className="py-2 pr-3 font-mono">{row.cpu}</td>
                <td className="py-2 pr-3 font-mono">{row.mem}</td>
                <td className="py-2">
                  <div className="flex flex-wrap gap-2">
                    <Button label={busyPid === row.pid ? "Working…" : "Stop"} name={`Stop ${row.name}`} disabled={reading || busyPid > 0} onClick={() => { void stop(row, false); }} />
                    <Button label="Force stop" name={`Force stop ${row.name}`} disabled={reading || busyPid > 0} onClick={() => { void stop(row, true); }} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
