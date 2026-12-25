// Run from web/: node --experimental-strip-types --test lib/signInNext.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { SIGNED_IN_HOME, safeSitePath, signInDestination } from "./signInNext.ts";

const params = (query: string) => new URLSearchParams(query);

test("a path on this site is kept as it is", () => {
  assert.equal(safeSitePath("/pcs"), "/pcs");
  assert.equal(safeSitePath("/pcs/abc%20def"), "/pcs/abc%20def");
  assert.equal(safeSitePath("/auth/device?code=AB12"), "/auth/device?code=AB12");
  assert.equal(safeSitePath("  /admin  "), "/admin");
});

test("anything that leaves this site is refused", () => {
  for (const bad of [
    "", null, undefined, "pcs", "https://evil.example", "http://evil.example/pcs", "//evil.example", "///evil.example",
    "/\\evil.example", "\\\\evil.example", "/\t/evil.example", "/\n/evil.example", "javascript:alert(1)", "data:text/html,x",
    " //evil.example", "/pcs\\..\\x", `/${"a".repeat(2001)}`,
  ]) {
    assert.equal(safeSitePath(bad), undefined, JSON.stringify(bad));
  }
});

test("both names of the destination are read, return first", () => {
  assert.equal(signInDestination(params("next=/admin")), "/admin");
  assert.equal(signInDestination(params("return=/pcs")), "/pcs");
  assert.equal(signInDestination(params("return=/pcs&next=/admin")), "/pcs");
  assert.equal(signInDestination(params("return=//evil.example&next=/admin")), "/admin");
  assert.equal(signInDestination(params("next=https://evil.example")), undefined);
  assert.equal(signInDestination(params("")), undefined);
});

test("with no destination a signed-in user lands on My PCs", () => {
  assert.equal(SIGNED_IN_HOME, "/pcs");
});
