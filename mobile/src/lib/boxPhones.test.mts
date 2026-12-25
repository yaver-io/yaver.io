import test from "node:test";
import assert from "node:assert/strict";
import { parsePhones, phoneLine, removeAnswer, removePath, removeQuestion } from "./boxPhones.ts";

// The answers are copied from desktop/agent/box_direct.go (handleBoxDirectPhones).
const list = {
  ok: true, deviceId: "box-1", addresses: ["192.168.1.20:18080"], boxPublicKey: "k",
  phones: [
    { id: "phone-0001", name: "iPhone", addedAt: 1798156800 },
    { id: "phone-0002", name: "Android phone", addedAt: 1798243200, thisPhone: true },
  ],
};

test("the box's list, with the phone the box marked", () => {
  const phones = parsePhones(list)!;
  assert.deepEqual(phones.map((p) => [p.id, p.name, p.thisPhone]), [["phone-0001", "iPhone", false], ["phone-0002", "Android phone", true]]);
});

test("with internet the box marks nothing: the phone knows its own id", () => {
  const online = { ...list, phones: list.phones.map(({ thisPhone: _t, ...p }) => p) };
  assert.deepEqual(parsePhones(online, "phone-0001")!.map((p) => p.thisPhone), [true, false]);
  assert.deepEqual(parsePhones(online)!.map((p) => p.thisPhone), [false, false]);
});

test("anything that is not the box's answer is not a list", () => {
  for (const raw of [null, "x", {}, { ok: false, phones: [] }, { ok: true }, { ok: true, phones: "no" }]) assert.equal(parsePhones(raw), null);
  // An entry the box could never remove (bad id) is left out; a missing name still shows.
  assert.deepEqual(parsePhones({ ok: true, phones: [{ id: "x" }, null, { id: "phone-0003" }] }), [{ id: "phone-0003", name: "Phone", addedAt: 0, thisPhone: false }]);
});

test("the line under a phone", () => {
  const at = Math.floor(new Date(2026, 11, 25, 12).getTime() / 1000);
  assert.equal(phoneLine({ id: "phone-0001", name: "iPhone", addedAt: at, thisPhone: true }), "This phone · Added 25 Dec 2026");
  assert.equal(phoneLine({ id: "phone-0001", name: "iPhone", addedAt: at, thisPhone: false }), "Added 25 Dec 2026");
  assert.equal(phoneLine({ id: "phone-0001", name: "iPhone", addedAt: 0, thisPhone: false }), "");
});

test("the path says last=true only when asked", () => {
  assert.equal(removePath("phone-0001"), "/box/direct/phones?id=phone-0001");
  assert.equal(removePath("phone-0001", true), "/box/direct/phones?id=phone-0001&last=true");
});

test("the last phone: the box's own sentence becomes the question", () => {
  const sentence = "This is the only phone that can use the box without internet. Without it the box can be used only while it has internet, until a phone opens a PC again while both are online.";
  const a = removeAnswer(409, { ok: false, code: "BOX_LAST_PHONE", last: true, error: `BOX_LAST_PHONE: ${sentence} Ask again with last=true to remove it.` });
  assert.deepEqual(a, { kind: "last", question: sentence });
  // A box that says nothing more still gets a real question, never an empty one.
  const bare = removeAnswer(409, { ok: false, code: "BOX_LAST_PHONE" });
  assert.equal(bare.kind, "last");
  assert.ok(bare.kind === "last" && bare.question.length > 20);
  // Only the 409 with this code is a question. Anything else must not ask for a yes.
  assert.equal(removeAnswer(409, { ok: false, code: "SOMETHING_ELSE" }).kind, "failed");
  assert.equal(removeAnswer(200, { ok: false, code: "BOX_LAST_PHONE" }).kind, "failed");
});

test("removed: what the box says, and the list that is left", () => {
  const what = "This phone can no longer use the box without internet.";
  const a = removeAnswer(200, { ...list, phones: [list.phones[1]], removed: { id: "phone-0001", what } });
  assert.equal(a.kind, "removed");
  assert.ok(a.kind === "removed" && a.what === what && a.phones.length === 1 && a.phones[0].thisPhone);
  const quiet = removeAnswer(200, { ok: true, phones: [] });
  assert.deepEqual(quiet, { kind: "removed", what: "The phone was removed.", phones: [] });
});

test("unknown phone, old box, no answer", () => {
  assert.deepEqual(removeAnswer(404, { ok: false, code: "BOX_PHONE_UNKNOWN", error: "the box does not know this phone; nothing was removed" }),
    { kind: "unknown", message: "The box does not know this phone any more. Nothing was removed." });
  assert.equal(removeAnswer(404, null).kind, "failed");
  assert.match((removeAnswer(404, null) as { message: string }).message, /Update the box/);
  assert.match((removeAnswer(0, null) as { message: string }).message, /did not answer/);
  assert.match((removeAnswer(403, { ok: false, code: "BOX_DIRECT_NOT_ALLOWED" }) as { message: string }).message, /without internet/);
  assert.equal(removeAnswer(500, { ok: false, code: "BOX_DIRECT_FAILED", error: "disk" }).kind, "failed");
  // A 200 that is not the box's answer is not "removed".
  assert.equal(removeAnswer(200, { hello: 1 }).kind, "failed");
});

test("the first question: asked for one of several, not for the last", () => {
  const [a, b] = parsePhones(list)!;
  assert.deepEqual(removeQuestion(a, 2), { title: "Remove iPhone?", text: "It can then use the box only with internet." });
  assert.equal(removeQuestion(b, 2)!.title, "Remove this phone?");
  assert.equal(removeQuestion(a, 1), null);
});

test("no forbidden words in what the user reads", () => {
  const said = [
    ...[removeAnswer(404, { code: "BOX_PHONE_UNKNOWN" }), removeAnswer(404, null), removeAnswer(0, null), removeAnswer(403, { code: "BOX_DIRECT_NOT_ALLOWED" }), removeAnswer(500, null), removeAnswer(409, { code: "BOX_LAST_PHONE" })]
      .map((a) => ("message" in a ? a.message : "question" in a ? a.question : "")),
    removeQuestion(parsePhones(list)![0], 2)!.text,
  ].join(" ");
  assert.doesNotMatch(said, /\b(KVM|lease|token|agent|runner|session)\b/i);
});
