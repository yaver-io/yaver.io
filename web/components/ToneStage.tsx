"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

type Stop = { id: string; label: string };

/**
 * Wraps the front page bands (<section data-tone="paper|warm|ink" data-label="…">)
 * and adds the dots on the right. The bands themselves never change: the only
 * thing that follows the scroll is which dot is marked, and the dots' colour,
 * so they stay readable on the band behind them.
 */
export default function ToneStage({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [stops, setStops] = useState<Stop[]>([]);
  const [active, setActive] = useState({ id: "", tone: "paper" });

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const sections = Array.from(root.querySelectorAll<HTMLElement>("section[data-tone]"));
    setStops(sections.map((s) => ({ id: s.id, label: s.dataset.label || "" })));
    const middle = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const s = e.target as HTMLElement;
          setActive({ id: s.id, tone: s.dataset.tone || "paper" });
        }
      },
      { rootMargin: "-50% 0px -50% 0px" },
    );
    sections.forEach((s) => middle.observe(s));
    return () => middle.disconnect();
  }, []);

  return (
    <div ref={ref} className="tone-stage">
      {children}
      {stops.length > 0 && (
        <nav aria-label="Sections" className="tone-dots" data-tone={active.tone}>
          {stops.map((s) => (
            <a key={s.id} href={`#${s.id}`} aria-label={s.label} aria-current={active.id === s.id ? "true" : undefined} title={s.label} />
          ))}
        </nav>
      )}
    </div>
  );
}
