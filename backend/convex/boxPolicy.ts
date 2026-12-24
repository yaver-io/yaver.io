// Rules for Yaver Boxes: who may open one, and how much video our relay carries.
// Pure, so they are tested without a backend.

export const GB = 1_000_000_000;
export const INCLUDED_GB_PER_MONTH = 10;
export const INCLUDED_YEARS = 10;
export const MAX_PEOPLE = 20;
export const TICKET_MS = 12 * 60 * 60 * 1000;
/** One report can never claim more than an hour at 20 Mbit/s. */
export const MAX_REPORT_BYTES = 9 * GB;

export function cleanEmail(raw: unknown): string | null {
  const email = String(raw ?? "").trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(email) ? email : null;
}

export const monthOf = (now: number) => new Date(now).toISOString().slice(0, 7);

export function includedUntil(startedAt: number): number {
  const end = new Date(startedAt);
  end.setUTCFullYear(end.getUTCFullYear() + INCLUDED_YEARS);
  return end.getTime();
}

export interface BoxUse { startedAt: number; month: string; usedBytes: number; packBytes: number }

const included = (use: BoxUse, now: number) => (now < includedUntil(use.startedAt) ? INCLUDED_GB_PER_MONTH * GB : 0);
const usedThisMonth = (use: BoxUse, now: number) => (use.month === monthOf(now) ? use.usedBytes : 0);

/** Bytes our relay may still carry: this month's share first, then bought packs. */
export function bytesLeft(use: BoxUse, now: number): number {
  return Math.max(0, included(use, now) - usedThisMonth(use, now)) + Math.max(0, use.packBytes);
}

export function addUse(use: BoxUse, bytes: number, now: number): BoxUse {
  const add = Math.max(0, Math.min(MAX_REPORT_BYTES, Math.floor(Number(bytes) || 0)));
  const before = usedThisMonth(use, now);
  const free = Math.max(0, included(use, now) - before);
  return { ...use, month: monthOf(now), usedBytes: before + add, packBytes: Math.max(0, use.packBytes - Math.max(0, add - free)) };
}

/** Port 53 addresses make browsers wait; Cloudflare's own guide says to drop them. */
export function usableIceServers(raw: unknown): { urls: string[]; username?: string; credential?: string }[] {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((s: any) => ({
    ...s, urls: (Array.isArray(s?.urls) ? s.urls : [s?.urls]).filter((u: unknown) => typeof u === "string" && !/:53(\?|$)/.test(u)),
  })).filter((s) => s.urls.length);
}
