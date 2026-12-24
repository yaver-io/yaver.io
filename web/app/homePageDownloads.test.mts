import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");

test("the homepage is about the box and leads to the downloads", () => {
  assert.match(source, /href="\/download"/);
  assert.match(source, /Yaver Box/);
  assert.doesNotMatch(source, /vibe|coding agent|Claude Code|Codex|OpenCode/i);
});

test("the homepage says the box cannot be bought yet", () => {
  assert.match(source, /in development and not on sale yet/);
});
