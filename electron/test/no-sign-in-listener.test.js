"use strict";

// The desktop app signs in inside its own window, on the site's sign-in page.
// It must never receive a sign-in through an address on this computer
// (the old way was http://127.0.0.1:<port>/callback?token=…): an address ends
// up in history and in every program that can read it.
//
// `yaver auth` (desktop/agent) is the only program with a listener on this
// computer, and the site answers it in a POST body tied to that program's own
// one-time code (web/lib/desktopHandoff.ts). This test keeps the desktop app
// from growing a second, weaker way in.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SRC = path.join(__dirname, "..", "src");
const files = fs.readdirSync(SRC).filter((f) => f.endsWith(".js"));

/** Code only: comments may describe the old way, code may not do it. */
function code(file) {
  return fs.readFileSync(path.join(SRC, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

test("the desktop app opens no listener to receive a sign-in", () => {
  assert.ok(files.includes("main.js") && files.length >= 10);
  for (const f of files) {
    const src = code(f);
    assert.ok(!/\b(?:http|https|net)\.createServer\s*\(/.test(src), `${f}: no listener`);
    assert.ok(!/\bcreateServer\s*\(/.test(src), `${f}: no listener`);
    assert.ok(!/19836/.test(src), `${f}: the sign-in listener address is not for the desktop app`);
    assert.ok(!/\/callback\?token=/.test(src), `${f}: a sign-in is never read from or written to an address`);
    assert.ok(!/client=desktop/.test(src), `${f}: the desktop app does not start the other program's sign-in`);
  }
});

test("the sign-in listener's address is not a page the window may show", () => {
  const { isAllowedAppUrl } = require("../src/navigation-policy");
  assert.equal(isAllowedAppUrl("http://127.0.0.1:19836/callback"), false);
  assert.equal(isAllowedAppUrl("http://localhost:19836/callback?token=x"), false);
  assert.equal(isAllowedAppUrl("http://127.0.0.1:19836/pcs"), false);
});
