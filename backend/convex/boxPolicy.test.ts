import assert from "node:assert/strict";
import test from "node:test";
import { addUse, bytesLeft, cleanEmail, GB, includedUntil, usableIceServers } from "./boxPolicy.ts";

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
