"use client";

// Phones that may use the box without internet (for example on the box's own
// Wi-Fi). Owner only: list them, remove one. Removing the last one first shows
// the box's own sentence about what that means, and goes on only after a yes.
// Same rules as the phone screen mobile/app/box.tsx; logic in lib/boxPhones.ts.

import { useCallback, useEffect, useRef, useState } from "react";
import { PHONES_PATH, listProblem, parsePhones, phoneLine, removePhone, type BoxPhone } from "@/lib/boxPhones";
import { Button, GRAY, PanelQuestion, RED, useConfirm, type AskRaw } from "./kit";

export default function PhonesPanel({ askRaw, onClose }: { askRaw: AskRaw; onClose: () => void }) {
  const [phones, setPhones] = useState<BoxPhone[] | null>(null);
  const [busy, setBusy] = useState("load");
  const [problem, setProblem] = useState("");
  const [note, setNote] = useState("");
  const { pending, confirm } = useConfirm();
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);

  const load = useCallback(async () => {
    setBusy("load"); setProblem("");
    const r = await askRaw(PHONES_PATH, { method: "GET" }, 10000);
    if (gone.current) return;
    const list = r.status >= 200 && r.status < 300 ? parsePhones(r.body) : null;
    if (list) setPhones(list);
    else setProblem(listProblem(r.status));
    setBusy("");
  }, [askRaw]);
  useEffect(() => { void load(); }, [load]);

  const remove = async (p: BoxPhone) => {
    setBusy(p.id); setProblem(""); setNote("");
    const a = await removePhone(p, phones?.length ?? 0, (path) => askRaw(path, { method: "DELETE" }, 15000), confirm);
    if (gone.current) return;
    setBusy("");
    if (a.kind === "kept") return;
    if (a.kind === "removed") { setPhones(a.phones); setNote(a.what); return; }
    setProblem(a.message);
    if (a.kind === "unknown") void load(); // show the list as the box has it now
  };

  return (
    <div className="max-h-[45dvh] overflow-y-auto border-t px-3 py-3" style={{ borderColor: GRAY, backgroundColor: "#fff" }}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-2 text-base font-bold">Phones</span>
        <span className="min-w-0 flex-1 text-[15px]">
          {busy === "load" ? "Asking the box…" : "These phones can use the box without internet, for example on the box's own Wi-Fi."}
        </span>
        {problem && !phones ? <Button label="Try again" kind="main" disabled={busy !== ""} onClick={() => { void load(); }} /> : null}
        <Button label="Close" onClick={onClose} />
      </div>
      {problem ? <p role="alert" className="mt-2 text-[15px] font-semibold" style={{ color: RED }}>{problem}</p> : null}
      {note ? <p role="status" className="mt-2 text-[15px] font-semibold">{note}</p> : null}
      {pending ? <PanelQuestion ask={pending} /> : null}
      {phones?.length ? (
        <ul className="mt-2">
          {phones.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 border-t py-2" style={{ borderColor: GRAY }}>
              <div className="min-w-[200px] flex-1">
                <div className="text-[15px] font-semibold">{p.name}</div>
                {phoneLine(p) ? <div className="text-[14px]">{phoneLine(p)}</div> : null}
              </div>
              <Button label={busy === p.id ? "Working…" : "Remove"} name={`Remove ${p.name}`} disabled={busy !== ""} onClick={() => { void remove(p); }} />
            </li>
          ))}
        </ul>
      ) : phones ? (
        <p className="mt-2 text-[15px]">No phone yet. A phone is added by itself when it opens this PC in the Yaver app while both have internet.</p>
      ) : null}
    </div>
  );
}
