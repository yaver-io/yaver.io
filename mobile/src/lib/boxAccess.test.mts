import test from "node:test";
import assert from "node:assert/strict";
import { AccessError, SharedBoxWay, boxOnline } from "./boxAccess.ts";

const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status });

test("a shared box never sees my sign-in", async () => {
  const calls: { url: string; headers: any; body?: any }[] = [];
  globalThis.fetch = (async (url: string, init: any) => {
    calls.push({ url, headers: init.headers, body: init.body });
    if (url === "https://site/box") return reply(200, { ok: true, ticket: "ybt_abc", expiresAt: Date.now() + 3_600_000 });
    return reply(url.startsWith("https://far") ? 502 : 200, { ok: true });
  }) as any;
  const way = new SharedBoxWay("box-1", "https://site", () => "MY-SIGN-IN", () => ["https://far/", "https://near"]);
  await way.request("/kvm/status");
  assert.equal(calls.at(-1)!.url, "https://near/d/box-1/kvm/status");
  for (const c of calls) {
    if (c.url === "https://site/box") continue;
    assert.ok(!JSON.stringify(c).includes("MY-SIGN-IN"), c.url);
    assert.equal(c.headers.Authorization, "Bearer ybt_abc");
  }
  assert.equal(way.frameUrl(), "https://near/d/box-1/capture/frame.jpg?token=ybt_abc&__rp=ybt_abc");
});

test("access taken back is said in words", async () => {
  globalThis.fetch = (async () => reply(403, { ok: false, code: "NO_ACCESS" })) as any;
  const way = new SharedBoxWay("box-1", "https://site", () => "t", () => ["https://near"]);
  await assert.rejects(way.request("/kvm/status"), (e: any) => e instanceof AccessError && e.code === "NO_ACCESS" && /no longer/.test(e.message));
});

test("online means recent", () => {
  assert.equal(boxOnline({ isOnline: true, lastHeartbeat: 1000 }, 2000), true);
  assert.equal(boxOnline({ isOnline: true, lastHeartbeat: 1000 }, 1000 + 4 * 60_000), false);
  assert.equal(boxOnline({ relayConnected: true }, 0), true);
  assert.equal(boxOnline({}, 0), false);
});
