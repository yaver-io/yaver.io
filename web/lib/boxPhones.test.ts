// Run from web/: node --experimental-strip-types --test lib/boxPhones.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NO_ANSWER, OLD_BOX, lastQuestion, listProblem, parsePhones, phoneLine, removeAnswer, removePath, removePhone, removeQuestion,
} from "./boxPhones.ts";

const A = { id: "phone-aaaa-1111", name: "Front phone", addedAt: 1766620800 };
const B = { id: "phone-bbbb-2222", name: "", addedAt: 0 };
const LAST = {
  ok: false, code: "BOX_LAST_PHONE", last: true,
  error: "BOX_LAST_PHONE: This is the only phone that can use the box without internet. Without it the box can be used only while it has internet, until a phone opens a PC again while both are online. Ask again with last=true to remove it.",
};

test("the list keeps only rows the box could have made", () => {
  assert.deepEqual(parsePhones({ ok: true, phones: [A, B, { id: "x" }, null, { id: "bad id with spaces" }] }), [
    A, { id: B.id, name: "Phone", addedAt: 0 },
  ]);
  assert.equal(parsePhones({ ok: false, phones: [] }), null);
  assert.equal(parsePhones({ ok: true }), null);
  assert.equal(parsePhones(null), null);
  assert.match(phoneLine(A), /^Added \d{1,2} [A-Z][a-z]{2} 20\d\d$/);
  assert.equal(phoneLine({ ...B, name: "Phone" }), "");
});

test("the list's own problems are named", () => {
  assert.equal(listProblem(404), OLD_BOX);
  assert.equal(listProblem(0), NO_ANSWER);
  assert.equal(listProblem(403), "Only the box's owner can see its phones.");
  assert.equal(listProblem(500), NO_ANSWER);
});

test("the box's answer to a removal", () => {
  assert.equal(removePath("a b"), "/box/direct/phones?id=a%20b");
  assert.equal(removePath(A.id, true), `/box/direct/phones?id=${A.id}&last=true`);
  const last = removeAnswer(409, LAST);
  assert.equal(last.kind, "last");
  assert.ok(last.kind === "last" && last.question.startsWith("This is the only phone") && !/last=true|BOX_LAST_PHONE/.test(last.question));
  assert.equal(removeAnswer(409, { code: "BOX_LAST_PHONE" }).kind, "last");
  assert.equal(removeAnswer(404, { code: "BOX_PHONE_UNKNOWN" }).kind, "unknown");
  assert.deepEqual(removeAnswer(404, null), { kind: "failed", message: OLD_BOX });
  assert.deepEqual(removeAnswer(0, null), { kind: "failed", message: NO_ANSWER });
  assert.equal(removeAnswer(409, { code: "SOMETHING_ELSE" }).kind, "failed");
  assert.deepEqual(removeAnswer(200, { ok: true, phones: [B], removed: { id: A.id, what: "Said by the box." } }),
    { kind: "removed", what: "Said by the box.", phones: [{ id: B.id, name: "Phone", addedAt: 0 }] });
  assert.equal(removeAnswer(200, { ok: true }).kind, "failed");
});

test("one of several phones: one question, then one request without last", async () => {
  const sent: string[] = [];
  const asked: string[] = [];
  const r = await removePhone(A, 2,
    async (path) => { sent.push(path); return { status: 200, body: { ok: true, phones: [B], removed: { what: "Gone." } } }; },
    async (q) => { asked.push(q.title); return true; });
  assert.equal(r.kind, "removed");
  assert.deepEqual(sent, [removePath(A.id)]);
  assert.deepEqual(asked, ["Remove Front phone?"]);
  assert.deepEqual(removeQuestion(A, 2)?.yes, "Remove");
});

test("a no sends nothing", async () => {
  const sent: string[] = [];
  const r = await removePhone(A, 2, async (path) => { sent.push(path); return { status: 200, body: {} }; }, async () => false);
  assert.deepEqual(r, { kind: "kept" });
  assert.deepEqual(sent, []);
});

test("the last phone: the box's sentence is asked, and last=true goes only after a yes", async () => {
  assert.equal(removeQuestion(A, 1), null);
  // No: exactly one request, never with last.
  let sent: string[] = [];
  let asked: { title: string; warn: string; yes: string }[] = [];
  let r = await removePhone(A, 1,
    async (path) => { sent.push(path); return { status: 409, body: LAST }; },
    async (q) => { asked.push(q); return false; });
  assert.deepEqual(r, { kind: "kept" });
  assert.deepEqual(sent, [removePath(A.id)]);
  assert.ok(sent.every((p) => !p.includes("last")));
  assert.equal(asked.length, 1);
  assert.ok(asked[0].warn.startsWith("This is the only phone"));
  assert.deepEqual(asked[0], lastQuestion(A, asked[0].warn));

  // Yes: the second request carries last=true.
  sent = []; asked = [];
  r = await removePhone(A, 1,
    async (path) => { sent.push(path); return sent.length === 1 ? { status: 409, body: LAST } : { status: 200, body: { ok: true, phones: [], removed: { what: "No phone can use the box without internet now." } } }; },
    async (q) => { asked.push(q); return true; });
  assert.deepEqual(sent, [removePath(A.id), removePath(A.id, true)]);
  assert.deepEqual(r, { kind: "removed", what: "No phone can use the box without internet now.", phones: [] });

  // The list was stale (the page thought there were two): still the box's question, still a yes first.
  sent = []; asked = [];
  r = await removePhone(A, 2,
    async (path) => { sent.push(path); return { status: 409, body: LAST }; },
    async (q) => { asked.push(q); return asked.length === 1; });
  assert.deepEqual(r, { kind: "kept" });
  assert.deepEqual(sent, [removePath(A.id)]);
  assert.equal(asked.length, 2);
});

test("a box that asks twice is not obeyed in a loop", async () => {
  const sent: string[] = [];
  const r = await removePhone(A, 1, async (path) => { sent.push(path); return { status: 409, body: LAST }; }, async () => true);
  assert.equal(r.kind, "failed");
  assert.equal(sent.length, 2);
});
