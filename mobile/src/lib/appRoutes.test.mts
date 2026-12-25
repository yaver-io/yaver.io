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

test("the sign-in return screen never sends anybody to a screen the app does not show", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../../app/oauth-callback.tsx", import.meta.url), "utf8");
  const targets = [...source.matchAll(/router\.replace\(\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(targets.includes("/me"), "an added sign-in must end on the account screen");
  for (const target of targets) assert.equal(routeFor(target, true), null, `${target} is not a screen of the box app`);
  // No target hidden in an object either (the old one was { pathname: "/(tabs)/settings" }).
  assert.doesNotMatch(source, /pathname:\s*"/);
});
