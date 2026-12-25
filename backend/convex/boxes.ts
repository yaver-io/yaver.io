// Yaver Boxes: giving other people access, the one-box tickets they use, and
// how much video our relay carried. The owner's own access is unchanged.
//
// A guest never sends their sign-in to somebody else's box: a dishonest owner
// could keep it. They get a ticket that opens one box, and nothing else.
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { validateSessionInternal } from "./auth";
import { isActiveDeviceRow } from "./deviceRemoval";
import { addUse, bytesLeft, cleanEmail, GB, guestMayOpen, includedUntil, INCLUDED_GB_PER_MONTH, MAX_PEOPLE, mayAcceptShare, mayEndShare, monthOf, ownsBox, ticketOpens, TICKET_MS, type BoxUse } from "./boxPolicy";

type Fail = { ok: false; code: string };
const fail = (code: string): Fail => ({ ok: false, code });

async function who(ctx: QueryCtx, tokenHash: string) {
  const session = await validateSessionInternal(ctx, tokenHash);
  if (!session) return null;
  return { id: session.user._id, sessionId: session.sessionId, email: session.user.email.trim().toLowerCase(), name: session.user.fullName,
    proven: session.user.emailVerified === true, full: !session.scope || session.scope === "full" };
}
async function activeBox(ctx: QueryCtx, deviceId: string) {
  const row = await ctx.db.query("devices").withIndex("by_deviceId", (q) => q.eq("deviceId", deviceId)).first();
  return row && isActiveDeviceRow(row) ? row : null;
}
const sharesOf = (ctx: QueryCtx, deviceId: string) =>
  ctx.db.query("boxShares").withIndex("by_device", (q) => q.eq("deviceId", deviceId)).collect();

export const share = internalMutation({
  args: { tokenHash: v.string(), deviceId: v.string(), email: v.string() },
  handler: async (ctx, args) => {
    const me = await who(ctx, args.tokenHash);
    if (!me?.full) return fail("SIGNED_OUT");
    const box = await activeBox(ctx, args.deviceId);
    if (!box || !ownsBox(box, me.id)) return fail("NOT_YOUR_BOX");
    const email = cleanEmail(args.email);
    if (!email) return fail("BAD_EMAIL");
    if (email === me.email) return fail("YOURSELF");
    const now = Date.now();
    const rows = (await sharesOf(ctx, args.deviceId)).filter((r) => r.ownerUserId === me.id);
    if (rows.some((r) => r.email === email)) return { ok: true as const };
    if (rows.length >= MAX_PEOPLE) return fail("TOO_MANY");
    // The answer never says whether this address has an account.
    await ctx.db.insert("boxShares", { deviceId: args.deviceId, ownerUserId: me.id, email, status: "invited", createdAt: now, updatedAt: now });
    return { ok: true as const };
  },
});

export const people = internalQuery({
  args: { tokenHash: v.string(), deviceId: v.string() },
  handler: async (ctx, args) => {
    const me = await who(ctx, args.tokenHash);
    if (!me) return fail("SIGNED_OUT");
    const box = await activeBox(ctx, args.deviceId);
    if (!box || !ownsBox(box, me.id)) return fail("NOT_YOUR_BOX");
    const rows = (await sharesOf(ctx, args.deviceId)).filter((r) => r.ownerUserId === me.id);
    return { ok: true as const, people: rows.map((r) => ({ id: r._id, email: r.email, joined: r.status === "active" })) };
  },
});

async function dropTickets(ctx: MutationCtx, shareId: Id<"boxShares">) {
  for (const t of await ctx.db.query("boxTickets").withIndex("by_share", (q) => q.eq("shareId", shareId)).collect()) await ctx.db.delete(t._id);
}

/** The owner takes access back, or the guest leaves or says no. */
export const unshare = internalMutation({
  args: { tokenHash: v.string(), id: v.string() },
  handler: async (ctx, args) => {
    const me = await who(ctx, args.tokenHash);
    if (!me?.full) return fail("SIGNED_OUT");
    const id = ctx.db.normalizeId("boxShares", args.id);
    const row = id ? await ctx.db.get(id) : null;
    // One answer for "no such share" and "not yours": guessing an id tells nothing.
    if (!row || !mayEndShare(row, me)) return { ok: true as const };
    await dropTickets(ctx, row._id);
    await ctx.db.delete(row._id);
    return { ok: true as const };
  },
});

/** Boxes other people opened to me, and the ones waiting for my yes. */
export const forMe = internalQuery({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    const me = await who(ctx, args.tokenHash);
    if (!me?.full) return fail("SIGNED_OUT");
    const joined = await ctx.db.query("boxShares").withIndex("by_guest", (q) => q.eq("guestUserId", me.id)).collect();
    // Anyone can sign up with a foreign address, so only a proven one sees invitations.
    const waiting = me.proven
      ? (await ctx.db.query("boxShares").withIndex("by_email", (q) => q.eq("email", me.email)).collect()).filter((r) => r.status === "invited") : [];
    const show = async (row: (typeof joined)[number]) => {
      const box = await activeBox(ctx, row.deviceId);
      const owner = await ctx.db.get(row.ownerUserId);
      if (!box || !owner || !ownsBox(box, row.ownerUserId)) return null;
      return { id: row._id, name: box.alias || box.name, owner: owner.fullName || owner.email, box };
    };
    const list = <T>(all: (T | null)[]) => all.filter((x): x is T => x !== null);
    return {
      ok: true as const, needsProof: !me.proven,
      invitations: list(await Promise.all(waiting.map(show))).map(({ id, name, owner }) => ({ id, name, owner })),
      // Only what the app needs to show and reach the box; nothing about the rest of the owner's account.
      boxes: list(await Promise.all(joined.filter((r) => r.status === "active").map(show))).map(({ id, name, owner, box }) => ({
        shareId: id, owner, deviceId: box.deviceId, name, platform: box.platform, quicPort: box.quicPort,
        isOnline: box.isOnline, lastHeartbeat: box.lastHeartbeat, lastTunnelEvent: box.lastTunnelEvent, relayConnected: box.relayConnected ?? false,
      })),
    };
  },
});

export const accept = internalMutation({
  args: { tokenHash: v.string(), id: v.string() },
  handler: async (ctx, args) => {
    const me = await who(ctx, args.tokenHash);
    if (!me?.full) return fail("SIGNED_OUT");
    const id = ctx.db.normalizeId("boxShares", args.id);
    const row = id ? await ctx.db.get(id) : null;
    if (!row || !mayAcceptShare(row, me)) return fail("NO_INVITATION");
    await ctx.db.patch(row._id, { status: "active", guestUserId: me.id, updatedAt: Date.now() });
    return { ok: true as const };
  },
});

export const newTicket = internalMutation({
  args: { tokenHash: v.string(), deviceId: v.string(), ticketHash: v.string() },
  handler: async (ctx, args) => {
    const me = await who(ctx, args.tokenHash);
    if (!me?.full) return fail("SIGNED_OUT");
    const box = await activeBox(ctx, args.deviceId);
    const row = (await sharesOf(ctx, args.deviceId)).find((r) => r.guestUserId === me.id && r.status === "active");
    if (!box || !row || !guestMayOpen(box, row, me.id)) return fail("NO_ACCESS");
    const now = Date.now();
    const old = await ctx.db.query("boxTickets").withIndex("by_share", (q) => q.eq("shareId", row._id)).collect();
    for (const t of old) if (t.expiresAt < now) await ctx.db.delete(t._id);
    // A few phones and tablets at once, not an endless pile.
    for (const t of old.filter((t) => t.expiresAt >= now).sort((a, b) => b.expiresAt - a.expiresAt).slice(9)) await ctx.db.delete(t._id);
    // Tied to this sign-in: signing out ends the ticket (boxPolicy.ts, ticketSessionLives).
    await ctx.db.insert("boxTickets", { hash: args.ticketHash, shareId: row._id, deviceId: args.deviceId, expiresAt: now + TICKET_MS, sessionId: me.sessionId });
    return { ok: true as const, expiresAt: now + TICKET_MS };
  },
});

async function openTicket(ctx: QueryCtx, hash: string, deviceId: string) {
  const ticket = await ctx.db.query("boxTickets").withIndex("by_hash", (q) => q.eq("hash", hash)).first();
  if (!ticket) return null;
  const row = await ctx.db.get(ticket.shareId);
  const box = await activeBox(ctx, deviceId);
  const session = ticket.sessionId ? await ctx.db.get(ticket.sessionId) : null;
  if (!row || !box || !ticketOpens({ ticket, deviceId, share: row, box, session, now: Date.now() })) return null;
  return { ownerUserId: row.ownerUserId, guestUserId: row.guestUserId };
}

/** The box asks whether a guest's ticket opens it. Only the box's own account may ask. */
export const checkTicket = internalQuery({
  args: { tokenHash: v.string(), deviceId: v.string(), ticketHash: v.string() },
  handler: async (ctx, args) => {
    const me = await who(ctx, args.tokenHash);
    if (!me) return fail("SIGNED_OUT");
    const open = await openTicket(ctx, args.ticketHash, args.deviceId);
    return open && String(open.ownerUserId) === String(me.id) ? { ok: true as const } : fail("NO_ACCESS");
  },
});

/** Our relay asks the same before it carries a guest's request. */
export const relayTicket = internalQuery({
  args: { ticketHash: v.string(), deviceId: v.string() },
  handler: async (ctx, args) => {
    const open = await openTicket(ctx, args.ticketHash, args.deviceId);
    return open ? { ok: true as const, userId: open.ownerUserId } : fail("bad_password");
  },
});

// The free years belong to the hardware, so selling or resetting a box does not restart them.
async function useRow(ctx: QueryCtx, box: { hardwareId?: string; deviceId: string }) {
  const key = box.hardwareId || box.deviceId;
  return { key, row: await ctx.db.query("boxUse").withIndex("by_box", (q) => q.eq("boxKey", key)).first() };
}
const asUse = (row: BoxUse | null, now: number): BoxUse => row ?? { startedAt: now, month: monthOf(now), usedBytes: 0, packBytes: 0 };

export const allowance = internalQuery({
  args: { tokenHash: v.string(), deviceId: v.string() },
  handler: async (ctx, args) => {
    const me = await who(ctx, args.tokenHash);
    if (!me) return fail("SIGNED_OUT");
    const box = await activeBox(ctx, args.deviceId);
    if (!box || !ownsBox(box, me.id)) return fail("NOT_YOUR_BOX");
    const now = Date.now();
    const use = asUse((await useRow(ctx, box)).row, now);
    return { ok: true as const, left: bytesLeft(use, now), leftGb: Math.floor(bytesLeft(use, now) / GB * 10) / 10,
      monthlyGb: INCLUDED_GB_PER_MONTH, packGb: Math.floor(use.packBytes / GB * 10) / 10, until: includedUntil(use.startedAt) };
  },
});

export const recordUse = internalMutation({
  args: { tokenHash: v.string(), deviceId: v.string(), bytes: v.number() },
  handler: async (ctx, args) => {
    const me = await who(ctx, args.tokenHash);
    if (!me) return fail("SIGNED_OUT");
    const box = await activeBox(ctx, args.deviceId);
    if (!box || !ownsBox(box, me.id)) return fail("NOT_YOUR_BOX");
    const now = Date.now();
    const { key, row } = await useRow(ctx, box);
    const next = addUse(asUse(row, now), args.bytes, now);
    const fields = { startedAt: next.startedAt, month: next.month, usedBytes: next.usedBytes, packBytes: next.packBytes };
    if (row) await ctx.db.patch(row._id, fields); else await ctx.db.insert("boxUse", { boxKey: key, ...fields });
    return { ok: true as const, left: bytesLeft(next, now) };
  },
});

/** Called by the shop after a pack is paid. orderId makes a repeated call harmless. */
export const addPack = internalMutation({
  args: { deviceId: v.string(), gb: v.number(), orderId: v.string() },
  handler: async (ctx, args) => {
    if (!(args.gb > 0 && args.gb <= 10000)) return fail("BAD_PACK");
    if (await ctx.db.query("boxPacks").withIndex("by_order", (q) => q.eq("orderId", args.orderId)).first()) return { ok: true as const };
    const box = await activeBox(ctx, args.deviceId);
    if (!box) return fail("NO_BOX");
    const now = Date.now();
    const { key, row } = await useRow(ctx, box);
    const use = asUse(row, now);
    await ctx.db.insert("boxPacks", { orderId: args.orderId, boxKey: key, gb: args.gb, boughtAt: now });
    if (row) await ctx.db.patch(row._id, { packBytes: use.packBytes + args.gb * GB });
    else await ctx.db.insert("boxUse", { boxKey: key, startedAt: use.startedAt, month: use.month, usedBytes: 0, packBytes: args.gb * GB });
    return { ok: true as const };
  },
});

/** Account deletion: everything given and received goes. */
export async function deleteBoxSharesForUser(ctx: MutationCtx, userId: Id<"users">) {
  const given = await ctx.db.query("boxShares").withIndex("by_owner", (q) => q.eq("ownerUserId", userId)).collect();
  const got = await ctx.db.query("boxShares").withIndex("by_guest", (q) => q.eq("guestUserId", userId)).collect();
  for (const row of [...given, ...got]) { await dropTickets(ctx, row._id); await ctx.db.delete(row._id); }
}
/** Box removal: nobody keeps access. */
export async function deleteBoxSharesForDevice(ctx: MutationCtx, deviceId: string) {
  for (const row of await sharesOf(ctx, deviceId)) { await dropTickets(ctx, row._id); await ctx.db.delete(row._id); }
}
