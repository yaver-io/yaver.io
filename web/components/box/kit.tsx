"use client";

// The few shared pieces of the PC pages: their colours, one button, one yes/no question.
import { useCallback, useEffect, useRef, useState } from "react";
import type { YesNo } from "@/lib/boxMore";

export const BLUE = "#B8431A";
export const GRAY = "#D3D3D3";
export const PALE = "#ECECEC";
export const INK = "#171A2E";
export const RED = "#B3261E";

/** One request to the box. Throws a BoxError that carries the sentence to show. */
export type Ask = (path: string, init: { method: "GET" | "POST" | "DELETE"; body?: unknown }, timeoutMs?: number) => Promise<any>;

/** Like Ask, but hands back the box's status and body also when it says no. Never throws; status 0 = no answer. */
export type AskRaw = (path: string, init: { method: "GET" | "POST" | "DELETE"; body?: unknown }, timeoutMs?: number) => Promise<{ status: number; body: unknown }>;

/** A question the page asks before the box does something to the PC. */
export type Question = YesNo & { run: () => void };

export function Button({ label, onClick, disabled, kind = "plain", pressed, name }: {
  label: string; onClick: () => void; disabled?: boolean; kind?: "plain" | "main" | "danger"; pressed?: boolean; name?: string;
}) {
  const filled = kind !== "plain" || pressed;
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-pressed={pressed} aria-label={name}
      className="min-h-[40px] rounded-lg border px-4 text-[15px] font-semibold disabled:cursor-not-allowed disabled:opacity-45"
      style={{ borderColor: filled ? "transparent" : GRAY, backgroundColor: kind === "danger" ? RED : filled ? BLUE : "#fff", color: filled ? "#fff" : INK }}>
      {label}
    </button>
  );
}

/** The yes/no question. What the box will type is shown exactly, in its own font. */
export function QuestionBar({ ask, onClose }: { ask: Question; onClose: () => void }) {
  return (
    <div role="alertdialog" aria-label={ask.title} className="flex flex-wrap items-center gap-3 border-t px-3 py-3" style={{ borderColor: GRAY, backgroundColor: "#fff" }}>
      <div className="min-w-0 flex-1">
        <div className="text-base font-bold">{ask.title}</div>
        <div className="text-[15px]">{ask.warn}</div>
        {ask.typed ? (
          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all rounded-lg border px-3 py-2 font-mono text-[14px]" style={{ borderColor: GRAY, backgroundColor: PALE }}>{ask.typed}</pre>
        ) : null}
      </div>
      <Button label="Cancel" onClick={onClose} />
      <Button label={ask.yes} kind="danger" onClick={() => { const run = ask.run; onClose(); run(); }} />
    </div>
  );
}

/** A yes/no question that answers: yes is true, Cancel (or leaving the panel) is false. */
export type Confirm = (q: YesNo) => Promise<boolean>;
type Pending = YesNo & { answer: (yes: boolean) => void };

export function useConfirm(): { pending: Pending | null; confirm: Confirm } {
  const [pending, setPending] = useState<Pending | null>(null);
  const open = useRef<Pending | null>(null);
  // Leaving the panel is a no.
  useEffect(() => () => { open.current?.answer(false); }, []);
  const confirm = useCallback<Confirm>((q) => new Promise<boolean>((done) => {
    open.current?.answer(false); // a new question replaces an unanswered one: that one is a no
    const p: Pending = { ...q, answer: (yes) => { if (open.current === p) { open.current = null; setPending(null); } done(yes); } };
    open.current = p;
    setPending(p);
  }), []);
  return { pending, confirm };
}

/** The question inside a panel. Same look as QuestionBar. */
export function PanelQuestion({ ask }: { ask: Pending }) {
  return (
    <div role="alertdialog" aria-label={ask.title} className="mt-2 flex flex-wrap items-center gap-3 rounded-lg border px-3 py-3" style={{ borderColor: GRAY }}>
      <div className="min-w-0 flex-1">
        <div className="text-base font-bold">{ask.title}</div>
        <div className="text-[15px]">{ask.warn}</div>
        {ask.typed ? (
          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all rounded-lg border px-3 py-2 font-mono text-[14px]" style={{ borderColor: GRAY, backgroundColor: PALE }}>{ask.typed}</pre>
        ) : null}
      </div>
      <Button label="Cancel" onClick={() => ask.answer(false)} />
      <Button label={ask.yes} kind="danger" onClick={() => ask.answer(true)} />
    </div>
  );
}
