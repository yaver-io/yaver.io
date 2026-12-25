import assert from "node:assert/strict";
import test from "node:test";
import { addUse, bytesLeft, cleanEmail, GB, guestMayOpen, includedUntil, mayAcceptShare, mayEndShare, ownsBox, ticketOpens, usableIceServers } from "./boxPolicy.ts";

const now = Date.UTC(2027, 4, 10);
const fresh = { startedAt: Date.UTC(2027, 0, 1), month: "2027-05", usedBytes: 0, packBytes: 0 };

test("e-mail addresses are cleaned and bad ones refused", () => {
  assert.equal(cleanEmail("  Ann@Example.COM "), "ann@example.com");
  for (const bad of ["", "ann", "ann@", "a b@c.de", "a@b", "<x@y.zz>", null]) assert.equal(cleanEmail(bad), null);
});
test("the monthly share runs out, then comes back next month", () => {
  const used = addUse(addUse(fresh, 6 * GB, now), 6 * GB, now);
  assert.equal(bytesLeft(used, now), 0);
  assert.equal(bytesLeft(used, Date.UTC(2027, 5, 1)), 10 * GB);
});
test("a pack is only touched after the monthly share", () => {
  const use = addUse({ ...fresh, packBytes: 100 * GB }, 8 * GB, now);
  assert.equal(use.packBytes, 100 * GB);
  const more = addUse(use, 5 * GB, now);
  assert.equal(more.packBytes, 97 * GB);
  assert.equal(addUse(more, 1 * GB, now).packBytes, 96 * GB);
});
test("after ten years only packs are left", () => {
  const later = Date.UTC(2037, 0, 2);
  assert.ok(later > includedUntil(fresh.startedAt));
  assert.equal(bytesLeft(fresh, later), 0);
  assert.equal(bytesLeft({ ...fresh, packBytes: GB }, later), GB);
});
test("false reports cannot add or give back video", () => {
  assert.equal(addUse(fresh, -5, now).usedBytes, 0);
  assert.equal(addUse(fresh, NaN, now).usedBytes, 0);
  assert.equal(addUse(fresh, 1e15, now).usedBytes, 9 * GB);
});
test("slow port 53 addresses are dropped", () => {
  assert.deepEqual(usableIceServers({ urls: ["turn:a:3478?transport=udp", "turn:a:53?transport=udp"], username: "u" }),
    [{ urls: ["turn:a:3478?transport=udp"], username: "u" }]);
  assert.deepEqual(usableIceServers(undefined), []);
});

// ── Who may open a box: user A, user B (a stranger), guest G ─────────
const boxA = { userId: "A" };
const active = { ownerUserId: "A", guestUserId: "G", email: "g@example.com", status: "active" };
const invited = { ownerUserId: "A", email: "g@example.com", status: "invited" };
const G = { id: "G", email: "g@example.com", proven: true };
const B = { id: "B", email: "b@example.com", proven: true };
const liveTicket = { deviceId: "box-a", expiresAt: now + 1000 };
const liveSession = { userId: "G", expiresAt: now + 1000 };
const opens = (over: object) => ticketOpens({ ticket: liveTicket, deviceId: "box-a", share: active, box: boxA, session: liveSession, now, ...over });

test("user B with user A's box id gets nothing, the same as for an unknown or removed box", () => {
  assert.equal(ownsBox(boxA, "A"), true);
  assert.equal(ownsBox(boxA, "B"), false);
  assert.equal(ownsBox(null, "B"), false);
  assert.equal(ownsBox({ userId: "A", removed: true }, "A"), false);
  assert.equal(ownsBox({ userId: "" }, ""), false);
  assert.equal(guestMayOpen(boxA, active, "B"), false);
  assert.equal(guestMayOpen(boxA, null, "B"), false);
});
test("a guest opens the one shared box, and only while the share stands", () => {
  assert.equal(guestMayOpen(boxA, active, "G"), true);
  assert.equal(guestMayOpen(boxA, invited, "G"), false, "invited is not yet access");
  assert.equal(guestMayOpen(boxA, null, "G"), false, "share removed");
  assert.equal(guestMayOpen({ userId: "A", removed: true }, active, "G"), false, "box removed");
  assert.equal(guestMayOpen({ userId: "C" }, active, "G"), false, "the box changed hands: the old owner's share is void");
  assert.equal(guestMayOpen(null, active, "G"), false);
});
test("a ticket opens one box, until it expires, the share is removed or the box is removed", () => {
  assert.equal(opens({}), true);
  assert.equal(opens({ deviceId: "box-b" }), false, "a ticket for box A never opens box B");
  assert.equal(opens({ ticket: { ...liveTicket, expiresAt: now - 1 } }), false, "expired");
  assert.equal(opens({ ticket: null }), false);
  assert.equal(opens({ share: null }), false, "share removed");
  assert.equal(opens({ share: invited }), false);
  assert.equal(opens({ box: null }), false, "box unknown");
  assert.equal(opens({ box: { userId: "A", removed: true } }), false, "box removed");
  assert.equal(opens({ box: { userId: "C" } }), false, "box changed hands");
  assert.equal(opens({ deviceId: "" }), false);
});
test("a ticket dies with the sign-in that asked for it", () => {
  assert.equal(opens({ session: null }), false, "the guest signed out, or the ticket names no sign-in");
  assert.equal(opens({ session: undefined }), false);
  assert.equal(opens({ session: { ...liveSession, expiresAt: now - 1 } }), false, "the sign-in expired");
  assert.equal(opens({ session: { ...liveSession, userId: "B" } }), false, "somebody else's sign-in");
  assert.equal(opens({ session: { ...liveSession, userId: "A" } }), false, "the owner's sign-in is not the guest's");
});
test("an invitation is accepted only by the proven holder of that address", () => {
  assert.equal(mayAcceptShare(invited, G), true);
  assert.equal(mayAcceptShare(invited, { ...G, proven: false }), false, "anyone can sign up with a foreign address");
  assert.equal(mayAcceptShare(invited, B), false);
  assert.equal(mayAcceptShare(active, G), false);
  assert.equal(mayAcceptShare(null, G), false);
  assert.equal(mayAcceptShare({ ...invited, email: "" }, { id: "X", email: "", proven: true }), false);
});
test("only the owner, the guest or the invited person can end a share", () => {
  assert.equal(mayEndShare(active, { id: "A", email: "a@example.com", proven: true }), true);
  assert.equal(mayEndShare(active, G), true);
  assert.equal(mayEndShare(invited, G), true, "saying no to an invitation");
  assert.equal(mayEndShare(active, B), false);
  assert.equal(mayEndShare(invited, B), false);
  assert.equal(mayEndShare(null, B), false);
});
