// Run from web/: node --experimental-strip-types --test lib/desktopHandoff.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  DESKTOP_LISTENER, DESKTOP_NO_SIGN_IN, DESKTOP_OLD_PROGRAM, desktopHandoff, desktopState, sendDesktopHandoff, tokenFromCookie,
} from "./desktopHandoff.ts";

const STATE = "a".repeat(20) + "B-_9".repeat(5);
const TOKEN = "sign-in-value-1234567890";

test("the sign-in travels in the body, never in the address", () => {
  const h = desktopHandoff(TOKEN, STATE);
  assert.ok(h.ok);
  assert.equal(h.method, "POST");
  assert.equal(h.action, DESKTOP_LISTENER);
  assert.deepEqual(h.fields, { token: TOKEN, state: STATE });
  const u = new URL(h.action);
  assert.equal(u.search, "");
  assert.equal(u.hash, "");
  assert.equal(u.hostname, "127.0.0.1");
  assert.ok(!h.action.includes(TOKEN) && !h.action.includes(STATE));
});

test("without a one-time code nothing is sent, and the page says why", () => {
  for (const bad of [undefined, null, "", "short", "x".repeat(31), "x".repeat(129), "has space".repeat(5), "a".repeat(40) + "&token=1", 42]) {
    const h = desktopHandoff(TOKEN, bad);
    assert.deepEqual(h, { ok: false, sentence: DESKTOP_OLD_PROGRAM }, String(bad));
  }
  assert.equal(desktopState(STATE), STATE);
  for (const bad of ["", "  ", null, undefined, "two words"]) {
    assert.deepEqual(desktopHandoff(bad, STATE), { ok: false, sentence: DESKTOP_NO_SIGN_IN }, String(bad));
  }
});

test("one hidden form is posted to the listener, with exactly the two fields", () => {
  const made: any[] = [];
  const doc = {
    createElement: (tag: string) => {
      const el: any = { tag, style: {}, children: [] as any[], submitted: 0, appendChild(c: any) { this.children.push(c); }, submit() { this.submitted++; } };
      made.push(el);
      return el;
    },
    body: { appended: [] as any[], appendChild(el: any) { this.appended.push(el); } },
  };
  assert.equal(sendDesktopHandoff(doc, TOKEN, STATE), null);
  const form = doc.body.appended[0];
  assert.equal(doc.body.appended.length, 1);
  assert.equal(form.method, "POST");
  assert.equal(form.action, DESKTOP_LISTENER);
  assert.equal(form.submitted, 1);
  assert.deepEqual(form.children.map((c: any) => [c.type, c.name, c.value]), [["hidden", "token", TOKEN], ["hidden", "state", STATE]]);

  const doc2 = { createElement: () => { throw new Error("must not build a form"); }, body: { appendChild() { throw new Error("no"); } } };
  assert.equal(sendDesktopHandoff(doc2, TOKEN, "old"), DESKTOP_OLD_PROGRAM);
});

test("the cookie is read by exact name", () => {
  assert.equal(tokenFromCookie("a=1; yaver_auth_token=abc%2Fdef; b=2"), "abc/def");
  assert.equal(tokenFromCookie("not_yaver_auth_token=zzz; x_yaver_auth_token=y"), "");
  assert.equal(tokenFromCookie(""), "");
  assert.equal(tokenFromCookie(undefined), "");
});

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(p);
  }
  return out;
}

test("no page or route writes a sign-in into the listener's address or the bridge page's address", () => {
  const root = new URL("..", import.meta.url).pathname;
  const files = [...sources(join(root, "app")), ...sources(join(root, "lib")), ...sources(join(root, "components"))];
  assert.ok(files.length > 50);
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    assert.ok(!/19836\/callback\?/.test(src), `${f}: the listener's address must carry nothing`);
    assert.ok(!/:19836/.test(src) || f.endsWith("desktopHandoff.ts"), `${f}: only desktopHandoff.ts names the listener`);
  }
  const route = readFileSync(join(root, "app/api/auth/oauth/[provider]/callback/route.ts"), "utf8");
  const desktop = route.slice(route.indexOf("const bridgeUrl"));
  const block = desktop.slice(0, desktop.indexOf("// SDK client"));
  assert.ok(block.includes("/auth/desktop-callback"));
  assert.ok(!/searchParams\.set\(\s*"token"/.test(block), "the bridge page's address must not carry the sign-in");
  for (const page of ["app/auth/page.tsx", "app/auth/totp/page.tsx", "app/auth/desktop-callback/page.tsx"]) {
    assert.ok(readFileSync(join(root, page), "utf8").includes("sendDesktopHandoff("), `${page} must hand over through sendDesktopHandoff`);
  }
});
