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

test("a device list that did not come is said in words, never as an empty home", async () => {
  const { listProblem } = await import("./boxAccess.ts");
  assert.equal(listProblem(null), "");
  assert.equal(listProblem("Local hidden-device cache was stale; restored your device list."), ""); // not a failure
  assert.match(listProblem("Device list request failed: HTTP 500"), /error \(500\)/);
  assert.match(listProblem("Device list request failed: HTTP 401"), /Sign in again/);
  assert.match(listProblem("Device list request failed: Network request failed"), /phone's internet/);
});

test("hidden invitations: what to do, and the link again", async () => {
  const { proofLine, sendProofLink, boxesForMe } = await import("./boxAccess.ts");
  assert.match(proofLine("me@example.com").text, /link we sent to me@example\.com/);
  assert.match(proofLine(null).text, /link we sent you/);
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init: any) => {
    calls.push(url);
    assert.ok(init.signal, "every request has a time limit");
    if (url.endsWith("/box")) return reply(200, { ok: true, needsProof: true, invitations: [], boxes: [] });
    return reply(200, { ok: true, alreadyVerified: false });
  }) as any;
  assert.equal((await boxesForMe("https://site", "t")).needsProof, true);
  assert.equal(await sendProofLink("https://site", "t"), "sent");
  assert.equal(calls.at(-1), "https://site/auth/verify-email/request");
  globalThis.fetch = (async () => reply(200, { ok: true, alreadyVerified: true })) as any;
  assert.equal(await sendProofLink("https://site", "t"), "already");
  globalThis.fetch = (async () => reply(400, { error: "x" })) as any;
  await assert.rejects(sendProofLink("https://site", "t"), (e: any) => e instanceof AccessError && e.code === "LINK_NOT_SENT" && /not sent/.test(e.message));
  globalThis.fetch = (async () => reply(401, {})) as any;
  await assert.rejects(sendProofLink("https://site", "t"), (e: any) => e.code === "SIGNED_OUT");
});

test("our server not answering ends as a named problem, not a wait for ever", async () => {
  const { askBoxServer } = await import("./boxAccess.ts");
  globalThis.fetch = ((_url: string, init: any) => new Promise((_done, fail) => {
    init.signal.addEventListener("abort", () => fail(new Error("aborted")));
    setTimeout(() => init.signal.dispatchEvent(new Event("abort")), 5); // what the time limit does
  })) as any;
  await assert.rejects(askBoxServer("https://site", "t", { do: "for_me" }), (e: any) => e instanceof AccessError && e.code === "OFFLINE");
});
