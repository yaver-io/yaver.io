"use client";

import { useState } from "react";

const BOOT: [string, string][] = [
  ["USB drive", "A repair system starts from the USB drive."],
  ["Ubuntu", "Ubuntu starts."],
  ["Windows Boot Manager", "Windows starts."],
  ["Enter setup", "The BIOS settings open."],
];
const HINT = "↑↓ to move, OK to select";

/**
 * The product in one picture: a PC stuck at its boot menu, the box, and a
 * phone whose buttons really move that menu. Nothing moves by itself.
 */
export default function BootDemo() {
  const [at, setAt] = useState(0);
  const [note, setNote] = useState(HINT);
  const press = (fn: () => void) => fn;
  const move = (d: number) => press(() => { setAt((a) => (a + d + BOOT.length) % BOOT.length); setNote(HINT); });
  const key = "flex h-11 items-center justify-center rounded-lg bg-[#d3d3d3] text-base font-semibold text-[#171a2e] transition-colors hover:bg-white active:bg-[#2233ad] active:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2a3fd0]";

  return (
    <div className="mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)_132px] items-end gap-4 text-left sm:grid-cols-[minmax(0,1fr)_auto_150px] sm:gap-0">
      <div>
        <div className="rounded-xl border-[6px] border-[#a9a9a9] bg-[#d3d3d3] font-mono text-[13px] text-[#171a2e] sm:text-[15px]">
          <p className="border-b-2 border-[#a9a9a9] px-3 py-2 font-semibold sm:px-4">Boot menu</p>
          <ul className="py-2">
            {BOOT.map(([name], i) => (
              <li key={name} className={`px-3 py-1.5 sm:px-4 ${i === at ? "bg-[#2a3fd0] text-white" : ""}`}>{name}</li>
            ))}
          </ul>
          <p aria-live="polite" className="min-h-[2.75rem] border-t-2 border-[#a9a9a9] px-3 py-2 text-xs text-[#454a5e] sm:px-4 sm:text-sm">{note}</p>
        </div>
        <div aria-hidden className="mx-auto h-5 w-16 bg-[#a9a9a9] [clip-path:polygon(12%_0,88%_0,100%_100%,0_100%)]" />
      </div>

      <div aria-hidden className="hidden items-center pb-10 sm:flex">
        <span className="h-1 w-6 bg-[#171a2e]" />
        <span className="flex h-12 w-24 items-center justify-center rounded-2xl border-b-4 border-[#a9a9a9] bg-white text-xs font-semibold text-[#2a3fd0]">Yaver Box</span>
        <span className="h-0 w-6 border-t-4 border-dotted border-[#171a2e]/50" />
      </div>

      <div className="rounded-[22px] bg-[#171a2e] p-1.5">
        <div className="grid grid-cols-3 gap-1.5 rounded-[17px] bg-[#ececec] px-2 pb-3 pt-2">
          <p className="col-span-3 pb-1 text-center text-xs font-semibold text-[#171a2e]">Try it</p>
          <span />
          <button type="button" aria-label="Up" onClick={move(-1)} className={key}>↑</button>
          <span />
          <button type="button" aria-label="Escape" onClick={press(() => { setAt(0); setNote(HINT); })} className={`${key} text-sm`}>Esc</button>
          <button type="button" aria-label="Enter" onClick={press(() => setNote(BOOT[at][1]))} className={`${key} !bg-[#2a3fd0] !text-white hover:!bg-[#2233ad]`}>OK</button>
          <button type="button" aria-label="Delete" onClick={press(() => { setAt(3); setNote(BOOT[3][1]); })} className={`${key} text-sm`}>Del</button>
          <span />
          <button type="button" aria-label="Down" onClick={move(1)} className={key}>↓</button>
          <span />
        </div>
      </div>
    </div>
  );
}
