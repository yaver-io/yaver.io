// Run from web/: node --experimental-strip-types --test lib/sharedAsk.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { SHARED_NEED_HOSTED, maySendSignInToThisSite, sharedAskWay } from "./sharedAsk.ts";

test("the hosted account asks this site", () => {
  for (const none of [null, undefined, "", "   "]) {
    assert.deepEqual(sharedAskWay(none), { kind: "hosted", url: "/api/box" });
    assert.equal(maySendSignInToThisSite(none), true);
  }
});

test("with a private server saved, the sign-in never goes to this site", () => {
  for (const saved of ["https://my.example.org", "https://my.example.org/base/", "http://my.example.org", "not an address", "https://user:pw@my.example.org"]) {
    const way = sharedAskWay(saved);
    assert.deepEqual(way, { kind: "none", sentence: SHARED_NEED_HOSTED }, saved);
    assert.equal(maySendSignInToThisSite(saved), false, saved);
    // Also when asking the private server directly becomes possible.
    assert.notEqual(sharedAskWay(saved, true).kind, "hosted", saved);
  }
});

test("when the private server can be asked, it is asked itself, at its own address", () => {
  assert.deepEqual(sharedAskWay("https://my.example.org/", true), { kind: "direct", url: "https://my.example.org/box" });
  // An address that is not a valid https address is never asked.
  assert.equal(sharedAskWay("http://my.example.org", true).kind, "none");
  assert.equal(sharedAskWay("https://my.example.org/?x=1", true).kind, "none");
});

test("the sentence is plain", () => {
  assert.ok(!/token|session|agent|runner|KVM|lease/i.test(SHARED_NEED_HOSTED));
  assert.match(SHARED_NEED_HOSTED, /your own server/);
});

test("the page code decides before it sends anything", () => {
  const way = readFileSync(new URL("../components/box/boxWay.ts", import.meta.url), "utf8");
  const fn = way.slice(way.indexOf("export async function askAboutShared"), way.indexOf("class SharedLine"));
  assert.ok(fn.includes("sharedAskWay(storedPrivateVpsAddress())"), "askAboutShared must decide first");
  assert.ok(fn.indexOf("sharedAskWay(") < fn.indexOf("fetch("), "the decision comes before the request");
  assert.ok(!fn.includes('fetch("/api/box"'), "the address comes from the decision, not from a fixed text");
  const hook = readFileSync(new URL("../components/box/useSharedPcs.ts", import.meta.url), "utf8");
  assert.ok(hook.includes("sharedAskWay("), "the list must not start asking once a minute when nobody can be asked");
});
