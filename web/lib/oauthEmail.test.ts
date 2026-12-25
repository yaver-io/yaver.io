// Run from web/: node --experimental-strip-types --test lib/oauthEmail.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { provenEmail, unprovenSentence } from "./oauthEmail.ts";

test("Microsoft: an address counts only with a claim that proves it", () => {
  assert.deepEqual(provenEmail("microsoft", { email: "A@Example.com", xms_edov: true }), { proven: true, email: "a@example.com" });
  assert.deepEqual(provenEmail("microsoft", { email: "a@example.com", email_verified: true }), { proven: true, email: "a@example.com" });
  // The old code took these two.
  assert.equal(provenEmail("microsoft", { email: "victim@example.com" }).proven, false);
  assert.equal(provenEmail("microsoft", { preferred_username: "victim@example.com" }).proven, false);
  assert.equal(provenEmail("microsoft", { preferred_username: "victim@example.com", xms_edov: true }).proven, false);
  assert.equal(provenEmail("microsoft", { email: "a@example.com", xms_edov: false, email_verified: "false" }).proven, false);
});

test("GitHub: only the main confirmed address of the e-mail list", () => {
  const list = [
    { email: "old@example.com", primary: false, verified: true },
    { email: "Main@Example.com", primary: true, verified: true },
  ];
  assert.deepEqual(provenEmail("github", { email: "profile@example.com" }, list), { proven: true, email: "main@example.com" });
  // The profile address alone proves nothing.
  assert.equal(provenEmail("github", { email: "victim@example.com" }).proven, false);
  // Main but not confirmed: refused, and a confirmed second address is not used in its place.
  assert.equal(provenEmail("github", {}, [
    { email: "victim@example.com", primary: true, verified: false },
    { email: "other@example.com", primary: false, verified: true },
  ]).proven, false);
  // The old code fell back to any address at all.
  assert.equal(provenEmail("github", {}, [{ email: "victim@example.com", primary: false, verified: false }]).proven, false);
  assert.equal(provenEmail("github", {}, "not a list").proven, false);
  assert.equal(provenEmail("github", {}, [null, 3, { primary: true, verified: true }]).proven, false);
});

test("GitLab: the address needs the confirmed flag", () => {
  assert.deepEqual(provenEmail("gitlab", { email: "a@example.com", email_verified: true }), { proven: true, email: "a@example.com" });
  assert.equal(provenEmail("gitlab", { email: "victim@example.com" }).proven, false);
  assert.equal(provenEmail("gitlab", { email: "victim@example.com", email_verified: false }).proven, false);
  assert.equal(provenEmail("gitlab", { email: "victim@example.com", email_verified: "true" }).proven, false);
});

test("Google and Apple keep their rule", () => {
  assert.equal(provenEmail("google", { email: "a@example.com", email_verified: true }).proven, true);
  assert.equal(provenEmail("google", { email: "a@example.com", verified_email: true }).proven, true);
  assert.equal(provenEmail("google", { email: "a@example.com" }).proven, false);
  assert.equal(provenEmail("apple", { email: "a@example.com", email_verified: "true" }).proven, true);
  assert.equal(provenEmail("apple", { email: "x@privaterelay.appleid.com", is_private_email: true }).proven, true);
  assert.equal(provenEmail("apple", { email: "a@example.com" }).proven, false);
});

test("an unproven answer never carries an address, and says why in plain words", () => {
  for (const p of ["google", "microsoft", "apple", "github", "gitlab"] as const) {
    const r = provenEmail(p, { email: "victim@example.com", preferred_username: "victim@example.com" }, [{ email: "victim@example.com" }]);
    assert.equal(r.proven, false, p);
    assert.equal(r.email, "", p);
    assert.ok(!r.proven && r.reason === unprovenSentence(p), p);
    assert.ok(!/token|session|agent|runner/i.test(unprovenSentence(p)), p);
  }
  assert.equal(provenEmail("microsoft", null).proven, false);
  assert.equal(provenEmail("gitlab", { email: "no-at-sign", email_verified: true }).proven, false);
  assert.equal(provenEmail("nope" as never, { email: "a@example.com", email_verified: true }).proven, false);
});

test("the sign-in code takes its address only from this decision", () => {
  const src = readFileSync(new URL("./oauth.ts", import.meta.url), "utf8");
  assert.ok(src.includes("provenEmail("), "oauth.ts must call provenEmail");
  assert.ok(!src.includes("preferred_username) as string"), "the sign-in name is not an address");
  assert.ok(!src.includes("anyEmail"), "no fallback to an unconfirmed GitHub address");
  assert.ok(!/email:\s*data\.email/.test(src), "no address straight from the provider's answer");
  assert.ok(!/email:\s*payload\.email/.test(src), "no address straight from the id_token");
});
