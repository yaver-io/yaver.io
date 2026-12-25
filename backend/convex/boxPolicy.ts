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

// ── Who may open a box ───────────────────────────────────────────────
// Every answer comes from here, so it is the same on every route: a box that
// is not yours, a box that was removed and a box that never existed look
// exactly alike to a stranger.

type Ref = string | { toString(): string };
const sameId = (a: Ref | null | undefined, b: Ref | null | undefined) => a != null && b != null && String(a) !== "" && String(a) === String(b);

export interface BoxRow { userId?: Ref | null; removed?: boolean }
export interface ShareRow { ownerUserId?: Ref | null; guestUserId?: Ref | null; email?: string; status?: string }
export interface Asker { id: Ref; email: string; proven: boolean }

/** The box as its owner may use it: theirs, and still in the account. */
export function ownsBox(box: BoxRow | null | undefined, userId: Ref | null | undefined): boolean {
  return !!box && box.removed !== true && sameId(box.userId, userId);
}

/** A share counts only while the person who gave it still owns the box. */
function shareStands(box: BoxRow | null | undefined, share: ShareRow | null | undefined): boolean {
  return !!share && ownsBox(box, share.ownerUserId);
}

/** May this signed-in person get a ticket for the box as a guest? */
export function guestMayOpen(box: BoxRow | null | undefined, share: ShareRow | null | undefined, userId: Ref | null | undefined): boolean {
  return shareStands(box, share) && share!.status === "active" && sameId(share!.guestUserId, userId);
}

/** The guest's sign-in a ticket was made with, as it is now (null: gone). */
export interface TicketSession { userId?: Ref | null; expiresAt: number }

/** A ticket lives only as long as the sign-in that asked for it: when the
 *  guest signs out, or the sign-in is revoked or expires, the ticket is dead
 *  at the next check, not up to 12 hours later. A ticket that names no
 *  sign-in (made before this rule) opens nothing. */
export function ticketSessionLives(session: TicketSession | null | undefined, share: ShareRow | null | undefined, now: number): boolean {
  return !!session && !!share && session.expiresAt >= now && sameId(session.userId, share.guestUserId);
}

/** Does this ticket open this box right now? */
export function ticketOpens(args: {
  ticket: { deviceId: string; expiresAt: number } | null | undefined;
  deviceId: string;
  share: ShareRow | null | undefined;
  box: BoxRow | null | undefined;
  /** The sessions row the ticket names, or null when it is gone or unnamed. */
  session: TicketSession | null | undefined;
  now: number;
}): boolean {
  const t = args.ticket;
  if (!t || !args.deviceId || t.deviceId !== args.deviceId || t.expiresAt < args.now) return false;
  if (!ticketSessionLives(args.session, args.share, args.now)) return false;
  return shareStands(args.box, args.share) && args.share!.status === "active";
}

/** An invitation is for one proven address. Anyone can sign up with a foreign
 *  address, so an unproven one never sees or accepts it. */
export function mayAcceptShare(share: ShareRow | null | undefined, me: Asker): boolean {
  return !!share && share.status === "invited" && me.proven && !!me.email && share.email === me.email;
}

/** Who may end a share: the owner, the guest, or the invited person saying no. */
export function mayEndShare(share: ShareRow | null | undefined, me: Asker): boolean {
  if (!share) return false;
  return sameId(share.ownerUserId, me.id) || sameId(share.guestUserId, me.id) || mayAcceptShare(share, me);
}
