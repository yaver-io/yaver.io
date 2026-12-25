// Run: node --experimental-strip-types --test test/
// No dependencies. Ed25519 comes from Node's WebCrypto, the same API the
// Worker runtime offers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BOX_PATHS, GRANT_HEADER, NOT_FOUND_BODY, configFromEnv, decide, forwardHeaders, handle, labelOf } from "../src/gate.ts";
import type { ClosedList, GateConfig, Grant } from "../src/gate.ts";
import worker from "../src/index.ts";

const ZONE = "boxes.example.invalid";
const LABEL = "0123456789abcdef0123456789abcdef";
const OTHER_LABEL = "ffffffffffffffffffffffffffffffff";
const NOW = 1_798_000_100;

const b64url = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes as ArrayBuffer).toString("base64url");

async function keyPair() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return { private: pair.privateKey, public: b64url(await crypto.subtle.exportKey("raw", pair.publicKey)) };
}

const signer = await keyPair();
const retired = await keyPair(); // the other configured key: rotation
const stranger = await keyPair(); // not configured anywhere

const cfg: GateConfig = { zone: ZONE, publicKeys: [retired.public, signer.public], skewSeconds: 30, maxLifetimeSeconds: 300 };

function grantFor(over: Partial<Grant> = {}): Grant {
  return {
    boxId: "box-example-0001", label: LABEL, userId: "user-owner", role: "owner", shareId: "",
    clientKey: b64url(new Uint8Array(32)), issuedAt: NOW - 10, expiresAt: NOW + 290, ...over,
  };
}
const guestGrant = (over: Partial<Grant> = {}) => grantFor({ userId: "user-guest", role: "guest", shareId: "share-0001", ...over });

async function sign(grant: unknown, key: CryptoKey = signer.private): Promise<string> {
  const body = b64url(new TextEncoder().encode(JSON.stringify(grant)));
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode("yaver-box-grant-v1." + body));
  return "v1." + body + "." + b64url(sig);
}

function closedList(...keys: string[]): ClosedList & { asked: string[] } {
  const asked: string[] = [];
  return { asked, has: async (key) => (asked.push(key), keys.includes(key)) };
}

function request(opts: { label?: string; path?: string; grant?: string; headers?: Record<string, string>; method?: string } = {}): Request {
  const headers = new Headers(opts.headers);
  if (opts.grant !== undefined) headers.set(GRANT_HEADER, opts.grant);
  return new Request(`https://${opts.label ?? LABEL}.${ZONE}${opts.path ?? "/kvm/status"}`, { method: opts.method ?? "GET", headers });
}

async function reasonFor(req: Request, closed: ClosedList = closedList(), now = NOW, config = cfg): Promise<string> {
  const url = new URL(req.url);
  const d = await decide({ host: url.host, pathname: url.pathname, searchParams: url.searchParams, headers: req.headers }, config, closed, now);
  return d.ok ? "ok" : d.reason;
}

/** Runs the whole gate. `reached` says whether the request got as far as the box. */
async function through(req: Request, closed: ClosedList = closedList(), now = NOW) {
  let reached: Request | null = null;
  const res = await handle(req, cfg, closed, async (r) => ((reached = r), new Response("from the box", { status: 200 })), now);
  return { status: res.status, body: await res.text(), headers: JSON.stringify([...res.headers].sort()), reached: reached as Request | null };
}

test("the six refusals of 5.5, and more, are one identical 404", async () => {
  const owner = await sign(grantFor());
  const guest = await sign(guestGrant());
  const tampered = owner.split(".");
  tampered[1] = (await sign(grantFor({ userId: "user-someone-else" }))).split(".")[1];

  const cases: Record<string, { req: Request; closed?: ClosedList; reason: string }> = {
    "no grant": { req: request(), reason: "no_grant" },
    "bad signature (signed by a key that is not ours)": { req: request({ grant: await sign(grantFor(), stranger.private) }), reason: "bad_signature" },
    "bad signature (payload changed)": { req: request({ grant: tampered.join(".") }), reason: "bad_signature" },
    "expired": { req: request({ grant: await sign(grantFor({ issuedAt: NOW - 300, expiresAt: NOW })) }), reason: "time" },
    "label does not match host": { req: request({ label: OTHER_LABEL, grant: owner }), reason: "label" },
    "share on the closed list": { req: request({ grant: guest }), closed: closedList("share:share-0001"), reason: "share_closed" },
    "box on the closed list": { req: request({ grant: owner }), closed: closedList("box:box-example-0001"), reason: "box_closed" },
    "box on the closed list, guest grant": { req: request({ grant: guest }), closed: closedList("box:box-example-0001"), reason: "box_closed" },
    "not yet valid": { req: request({ grant: await sign(grantFor({ issuedAt: NOW + 31, expiresAt: NOW + 331 })) }), reason: "time" },
    "lifetime longer than allowed": { req: request({ grant: await sign(grantFor({ expiresAt: NOW + 3600 })) }), reason: "time" },
    "grant in the URL instead of the header": { req: request({ path: `/kvm/status?grant=${owner}` }), reason: "credential_in_url" },
    "grant in a URL parameter named like the header": { req: request({ path: `/kvm/status?x-yaver-box-grant=${owner}` }), reason: "no_grant" },
    "grant in any other URL parameter": { req: request({ path: `/kvm/status?g=${owner}` }), reason: "no_grant" },
    "valid grant plus a token in the URL": { req: request({ path: "/kvm/status?token=abc", grant: owner }), reason: "credential_in_url" },
    "a path that is not a box route": { req: request({ path: "/tasks", grant: owner }), reason: "path" },
    "a host that is not a box name": { req: new Request(`https://www.${ZONE}/kvm/status`, { headers: { [GRANT_HEADER]: owner } }), reason: "host" },
    "guest grant without a share id": { req: request({ grant: await sign(guestGrant({ shareId: "" })) }), reason: "bad_payload" },
    "owner grant carrying a share id": { req: request({ grant: await sign(grantFor({ shareId: "share-0001" })) }), reason: "bad_payload" },
    "a role that does not exist": { req: request({ grant: await sign({ ...grantFor(), role: "admin" }) }), reason: "bad_payload" },
    "not a grant at all": { req: request({ grant: "hello" }), reason: "bad_format" },
    "closed list cannot be read": { req: request({ grant: owner }), closed: { has: async () => { throw new Error("down"); } }, reason: "closed_list_unreadable" },
  };

  let first: { status: number; body: string; headers: string } | null = null;
  for (const [name, c] of Object.entries(cases)) {
    // Each case is refused for the reason it is named after, not by accident.
    assert.equal(await reasonFor(c.req.clone(), c.closed), c.reason, `${name}: refused for another reason`);
    const got = await through(c.req, c.closed);
    assert.equal(got.reached, null, `${name}: the request reached the box`);
    assert.equal(got.status, 404, `${name}: status`);
    assert.equal(got.body, NOT_FOUND_BODY, `${name}: body`);
    first ??= got;
    assert.equal(got.headers, first.headers, `${name}: headers differ`);
  }
});

test("a valid owner grant and a valid guest grant pass, and the box gets the grant", async () => {
  for (const [name, grant] of [["owner", grantFor()], ["guest", guestGrant()]] as const) {
    const token = await sign(grant);
    const closed = closedList("box:another-box", "share:another-share");
    const got = await through(request({ grant: token, method: "POST", path: "/kvm/action" }), closed);
    assert.equal(got.status, 200, name);
    assert.equal(got.body, "from the box");
    assert.ok(got.reached, `${name}: not forwarded`);
    // The box verifies the grant itself, so it must arrive unchanged.
    assert.equal(got.reached!.headers.get(GRANT_HEADER), token);
    assert.equal(got.reached!.method, "POST");
    assert.equal(new URL(got.reached!.url).pathname, "/kvm/action");
    assert.deepEqual(closed.asked, name === "owner" ? ["box:box-example-0001"] : ["box:box-example-0001", "share:share-0001"]);
  }
  // A grant signed with the other configured key passes too (key rotation).
  assert.equal(await reasonFor(request({ grant: await sign(grantFor(), retired.private) })), "ok");
  // Within the allowed clock difference before issuedAt.
  assert.equal(await reasonFor(request({ grant: await sign(grantFor({ issuedAt: NOW + 30, expiresAt: NOW + 330 })) })), "ok");
});

test("what could impersonate the gate, or carry a sign-in, does not reach the box", async () => {
  const got = await through(request({
    grant: await sign(grantFor()),
    headers: {
      "x-forwarded-for": "127.0.0.1", "x-real-ip": "127.0.0.1", forwarded: "for=127.0.0.1", "x-yaver-gate": "spoofed",
      "x-yaver-gate-user": "user-owner", authorization: "Bearer a-users-session", "cf-connecting-ip": "203.0.113.7", "x-keep": "kept",
    },
  }));
  const h = got.reached!.headers;
  assert.equal(h.get("x-forwarded-for"), "203.0.113.7");
  assert.equal(h.get("x-real-ip"), null);
  assert.equal(h.get("forwarded"), null);
  assert.equal(h.get("x-yaver-gate"), "1");
  assert.equal(h.get("x-yaver-gate-user"), null);
  assert.equal(h.get("authorization"), null);
  assert.equal(h.get("x-keep"), "kept");
  // The box's own per-request proof is not a bearer and stays.
  assert.equal(forwardHeaders(new Headers({ authorization: "YaverBox abc.def" })).get("authorization"), "YaverBox abc.def");
  assert.equal(forwardHeaders(new Headers()).get("x-forwarded-for"), "unknown");
});

test("host names and paths", () => {
  assert.equal(labelOf(`${LABEL}.${ZONE}`, ZONE), LABEL);
  assert.equal(labelOf(`${LABEL.toUpperCase()}.${ZONE}:443`, ZONE), LABEL);
  for (const host of [ZONE, `www.${ZONE}`, `${LABEL}.evil.example`, `${LABEL}.${ZONE}.evil.example`, `x.${LABEL}.${ZONE}`, `${LABEL}${ZONE}`, `box-example-0001.${ZONE}`]) {
    assert.equal(labelOf(host, ZONE), null, host);
  }
  assert.equal(labelOf(`${LABEL}.`, ""), null);
  for (const ok of ["/kvm/status", "/kvm/live", "/capture/frame.jpg", "/box/network", "/box/direct/ping"]) assert.ok(BOX_PATHS.test(ok), ok);
  for (const no of ["/", "/tasks", "/info", "/capture/frame.jpg/x", "/box/networks", "/vault/list", "/kvm", "//kvm/status"]) assert.ok(!BOX_PATHS.test(no), no);
});

test("the vectors made by the Go service verify here", async () => {
  const file = JSON.parse(readFileSync(new URL("../../../signin/testdata/grant_vectors.json", import.meta.url), "utf8"));
  assert.equal(String(file.header).toLowerCase(), GRANT_HEADER);
  const config: GateConfig = { zone: ZONE, publicKeys: file.publicKeys, skewSeconds: file.skewSeconds, maxLifetimeSeconds: file.maxLifetimeSeconds };
  let valid = 0;
  for (const v of file.vectors) {
    // Every vector is issued for the same label, so only the grant itself decides.
    const label = v.grant?.label ?? LABEL;
    const reason = await reasonFor(request({ label, grant: v.token }), closedList(), v.now, config);
    assert.equal(reason === "ok", v.valid, `vector "${v.name}": the gate says ${reason}`);
    if (!v.valid) continue;
    valid++;
    const url = new URL(request({ label }).url);
    const d = await decide({ host: url.host, pathname: url.pathname, searchParams: url.searchParams, headers: new Headers({ [GRANT_HEADER]: v.token }) }, config, closedList(), v.now);
    assert.ok(d.ok);
    assert.deepEqual(d.grant, v.grant, `vector "${v.name}": decoded fields`);
  }
  assert.ok(valid >= 3 && file.vectors.length - valid >= 5, "the vector file lost its cases");
});

test("the Worker entry refuses everything when it is not configured, and gates when it is", async () => {
  const kv = { get: async (key: string) => (key === "box:closed-box-0001" ? "1" : null) };
  const env = { BOX_ZONE: ZONE, GRANT_PUBLIC_KEYS: `${retired.public},${signer.public}`, BOX_CLOSED: kv };
  const nowSeconds = Math.floor(Date.now() / 1000);
  const live = (over: Partial<Grant> = {}) => sign(grantFor({ issuedAt: nowSeconds, expiresAt: nowSeconds + 300, ...over }));

  const realFetch = globalThis.fetch;
  let forwarded = 0;
  globalThis.fetch = (async () => (forwarded++, new Response("from the box"))) as typeof fetch;
  try {
    const ok = await worker.fetch(request({ grant: await live() }), env);
    assert.equal(ok.status, 200);
    assert.equal(forwarded, 1);

    for (const [name, res] of Object.entries({
      "no grant": await worker.fetch(request(), env),
      "closed box": await worker.fetch(request({ grant: await live({ boxId: "closed-box-0001" }) }), env),
      "placeholder zone": await worker.fetch(request({ grant: await live() }), { ...env, BOX_ZONE: "<box-zone>" }),
      "no keys": await worker.fetch(request({ grant: await live() }), { ...env, GRANT_PUBLIC_KEYS: "" }),
      "no closed list bound": await worker.fetch(request({ grant: await live() }), { ...env, BOX_CLOSED: undefined }),
      "a key that is not a key": await worker.fetch(request({ grant: await live() }), { ...env, GRANT_PUBLIC_KEYS: "not-a-key" }),
    })) {
      assert.equal(res.status, 404, name);
      assert.equal(await res.text(), NOT_FOUND_BODY, name);
    }
    assert.equal(forwarded, 1, "a refused request was forwarded");
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.throws(() => configFromEnv({ BOX_ZONE: ZONE, GRANT_PUBLIC_KEYS: "a,b,c", BOX_CLOSED: kv }));
  // The placeholders of wrangler.toml are refused as settings, each by itself.
  assert.throws(() => configFromEnv({ ...env, BOX_ZONE: "<box-zone>" }), /BOX_ZONE/);
  assert.throws(() => configFromEnv({ ...env, GRANT_PUBLIC_KEYS: "<grant-public-key>" }), /GRANT_PUBLIC_KEYS/);
  assert.equal(configFromEnv(env).cfg.zone, ZONE);
});
