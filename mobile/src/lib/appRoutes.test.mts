import assert from "node:assert/strict";
import test from "node:test";
import { routeFor } from "./appRoutes.ts";

test("signed out: only sign-in and legal screens", () => {
  for (const p of ["/login", "/auth/device", "/legal/privacy", "/"]) assert.equal(routeFor(p, false), null);
  for (const p of ["/pcs", "/pc-rescue", "/tasks", "/loginx"]) assert.equal(routeFor(p, false), "/login");
});
test("signed in: box screens open, old screens go Home", () => {
  for (const p of ["/pcs", "/add-box", "/me", "/pc-rescue"]) assert.equal(routeFor(p, true), null);
  // Every screen a box screen links to must be open, or the link lands on Home.
  for (const p of ["/pc-running", "/pc-keep", "/box", "/two-factor-setup", "/legal/terms"]) assert.equal(routeFor(p, true), null);
  for (const p of ["/tasks", "/more", "/vibe", "/shell", "/survey"]) assert.equal(routeFor(p, true), "/pcs");
});
