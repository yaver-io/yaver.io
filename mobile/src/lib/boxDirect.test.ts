/**
 * boxDirect.test.ts — `node --experimental-strip-types --test src/lib/boxDirect.test.ts`
 *
 * The phone's side of "use my box with no internet". The box here is a small
 * stand-in that follows desktop/agent/box_direct.go; the fixed numbers below are
 * the same ones as in box_direct_test.go, so phone and box cannot drift apart.
 */
import assert from "node:assert/strict";
import test from "node:test";
import crypto from "node:crypto";
import {
  BOX_WIFI_ADDRESS, DirectBoxWay, DirectError, boxProof, framePass, fromBase64, homeTiles, mac32, rememberBox,
  requestProof, sessionKeys, syncKnownBoxes, toBase64, type DirectCrypto, type KnownBox, type PhoneKey,
} from "./boxDirect.ts";
import { networkSummary, parseBoxNetwork } from "./boxNetwork.ts";

const der = (head: string, raw: Uint8Array) => Buffer.concat([Buffer.from(head, "hex"), raw]);
const secretOf = (raw: Uint8Array) => crypto.createPrivateKey({ key: der("302e020100300506032b656e04220420", raw), format: "der", type: "pkcs8" });
const publicOf = (secret: Uint8Array) => new Uint8Array(crypto.createPublicKey(secretOf(secret)).export({ format: "der", type: "spki" }).subarray(12));
// The app uses NaCl secretbox (tweetnacl); Node has none, so the tests seal with
// a stand-in. The real one is opened by the box in box_direct_test.go.
const pad = (key: Uint8Array, nonce: Uint8Array, n: number) => crypto.createHash("sha512").update(key).update(nonce).digest().subarray(0, n);
const c: DirectCrypto = {
  random: (n) => new Uint8Array(crypto.randomBytes(n)),
  sha512: (data) => new Uint8Array(crypto.createHash("sha512").update(data).digest()),
  x25519: (secret, theirs) => new Uint8Array(crypto.diffieHellman({
    privateKey: secretOf(secret), publicKey: crypto.createPublicKey({ key: der("302a300506032b656e032100", theirs), format: "der", type: "spki" }),
  })),
  seal: (key, nonce, plain) => { assert.ok(plain.length <= 64); const p = pad(key, nonce, plain.length); return plain.map((b, i) => b ^ p[i]); },
};

function phoneKey(id = "phone-0001"): PhoneKey {
  const secret = c.random(32);
  return { id, secretKey: toBase64(secret), publicKey: toBase64(publicOf(secret)) };
}

/** A box as box_direct.go makes it, behind a fetch that knows which addresses reach it. */
function fakeBox(id: string, addresses: string[]) {
  const secret = c.random(32);
  const phones = new Map<string, string>();
  const sessions = new Map<string, { keys: ReturnType<typeof sessionKeys>; seen: Set<string> }>();
  const got: string[] = [];
  const asked: string[] = [];
  const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status });
  const fetcher = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const at = new URL(url);
    asked.push(`${at.host}${at.pathname}`);
    if (!addresses.includes(at.host)) throw new TypeError("Network request failed");
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? init.body : "";
    if (at.pathname === "/box/direct/open") {
      const { phone, nonce } = JSON.parse(body);
      if (!phones.has(phone)) return reply(403, { ok: false, code: "BOX_PHONE_UNKNOWN" });
      const sid = toBase64(c.random(12), true), boxNonce = toBase64(c.random(16), true);
      const keys = sessionKeys(c, c.x25519(secret, fromBase64(phones.get(phone)!)), id, phone, nonce, boxNonce);
      sessions.set(sid, { keys, seen: new Set() });
      return reply(200, { ok: true, sid, nonce: boxNonce, proof: boxProof(c, keys, sid), deviceId: id });
    }
    const [sid, n] = String((init.headers as Record<string, string>)?.Authorization ?? "").replace("YaverBox ", "").split(".");
    const s = sessions.get(sid);
    if (!s) return reply(401, { ok: false, code: "BOX_DIRECT_SESSION" });
    const proof = `YaverBox ${requestProof(c, s.keys, sid, Number(n), method, at.pathname + at.search, body)}`;
    if ((init.headers as Record<string, string>).Authorization !== proof || s.seen.has(n)) return reply(401, { ok: false, code: "BOX_DIRECT_REFUSED" });
    s.seen.add(n);
    let plain = "";
    if (body) {
      if ((init.headers as Record<string, string>)["X-Yaver-Box-Sealed"] !== "1") return reply(400, { ok: false, code: "BOX_DIRECT_UNSEALED" });
      const raw = fromBase64(body);
      plain = new TextDecoder().decode(c.seal(s.keys.seal, raw.subarray(0, 24), raw.subarray(24)));
    }
    got.push(`${method} ${at.pathname}${at.search} ${plain}`.trim());
    return reply(200, { ok: true });
  };
  return {
    id, got, asked, fetcher, sessions,
    known: (name = "Office PC"): KnownBox => ({ id, name, publicKey: toBase64(publicOf(secret)), addresses: ["192.168.1.40:18080", BOX_WIFI_ADDRESS] }),
    enrol: (phone: PhoneKey) => phones.set(phone.id, phone.publicKey),
    forget: (phone: PhoneKey) => { phones.delete(phone.id); sessions.clear(); },
  };
}

test("phone and box make the same proofs (numbers shared with box_direct_test.go)", () => {
  const boxSecret = new Uint8Array(32).fill(1), phoneSecret = new Uint8Array(32).fill(2);
  assert.equal(toBase64(publicOf(phoneSecret)), "zo060cy2M+x7cMF4FKXHbs0CloUFDTRHRboFhw5YfVk=");
  const keys = sessionKeys(c, c.x25519(phoneSecret, publicOf(boxSecret)), "box-1", "phone-0001", "AAAAAAAAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBBBBBBBB");
  assert.equal(boxProof(c, keys, "SSSSSSSSSSSSSSSS"), "Z-B1fOuEnI85b6w_Wjmx0m9IqR1cVPC3fJr2hhsXeYQ");
  assert.equal(requestProof(c, keys, "SSSSSSSSSSSSSSSS", 7, "POST", "/kvm/action", "sealed-body"), "SSSSSSSSSSSSSSSS.7.PQIfkH3lpijCMS6T4D78sXdacsEa27W-tYMmtTMzHUM");
  assert.equal(framePass(c, keys, "SSSSSSSSSSSSSSSS"), "1XL1fXuUFOu-8J1fTdIELH2u");
  assert.equal(toBase64(keys.seal, true), "Iknvimfl4QmsdeSW_ot29cFsLk43L7igEoURcHG2fFw");
  // The home-made HMAC is the real HMAC-SHA-512.
  const key = c.random(200), text = "any text";
  assert.deepEqual(Buffer.from(mac32(c, key, text)), crypto.createHmac("sha512", key).update(text).digest().subarray(0, 32));
});

test("base64 goes both ways, also the kind used in addresses", () => {
  for (const n of [0, 1, 2, 3, 16, 31, 32, 33]) {
    const raw = c.random(n);
    assert.equal(toBase64(raw), Buffer.from(raw).toString("base64"));
    assert.equal(toBase64(raw, true), Buffer.from(raw).toString("base64url"));
    assert.deepEqual(fromBase64(toBase64(raw)), raw);
    assert.deepEqual(fromBase64(toBase64(raw, true)), raw);
  }
  assert.throws(() => fromBase64("not base64!"));
});

test("on the box's own Wi-Fi the phone finds the box, and what it types is sealed", async () => {
  const box = fakeBox("box-1", [BOX_WIFI_ADDRESS]); // the home address is gone: no internet, no home network
  const phone = phoneKey();
  box.enrol(phone);
  let sessions = 0;
  const way = new DirectBoxWay(box.known(), phone, c, { fetch: box.fetcher, onSession: () => { sessions++; } });
  await way.open();
  assert.equal(way.address, BOX_WIFI_ADDRESS);
  assert.deepEqual(box.asked, ["192.168.1.40:18080/box/direct/open", "10.42.0.1:18080/box/direct/open"]);

  let sent = "";
  const spy = (url: string, init?: RequestInit) => { sent += `${url} ${JSON.stringify(init?.headers)} ${String(init?.body ?? "")}\n`; return box.fetcher(url, init); };
  const spied = new DirectBoxWay(box.known(), phone, c, { fetch: spy });
  assert.equal((await spied.request("/kvm/status")).status, 200);
  assert.equal((await spied.request("/kvm/action", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"type":"text","text":"my password"}' })).status, 200);
  assert.deepEqual(box.got, ["GET /kvm/status", 'POST /kvm/action {"type":"text","text":"my password"}']);
  // Nothing secret went over the Wi-Fi: not the key, not the typed text, no sign-in.
  assert.ok(!sent.includes("my password") && !sent.includes(phone.secretKey) && !sent.includes("Bearer"));
  assert.match(spied.frameUrl(), /^http:\/\/10\.42\.0\.1:18080\/capture\/frame\.jpg\?ybd=[\w-]+\.frame\.[\w-]{24}$/);
  assert.equal(sessions, 1);
});

test("every request has a new number, and a restarted box is joined again", async () => {
  const box = fakeBox("box-1", [BOX_WIFI_ADDRESS]);
  const phone = phoneKey();
  box.enrol(phone);
  let sessions = 0;
  const way = new DirectBoxWay(box.known(), phone, c, { fetch: box.fetcher, onSession: () => { sessions++; } });
  await Promise.all([1, 2, 3, 4].map(() => way.request("/kvm/status")));
  assert.equal(box.got.length, 4);
  const before = way.frameUrl();
  box.sessions.clear(); // the box restarted
  assert.equal((await way.request("/kvm/power", { method: "POST", body: "{}" })).status, 200);
  assert.equal(sessions, 2);
  assert.notEqual(way.frameUrl(), before);
  way.close();
  assert.equal(way.frameUrl(), "");
});

test("a phone the box no longer knows, another box, and no box at all", async () => {
  const box = fakeBox("box-1", [BOX_WIFI_ADDRESS]);
  const phone = phoneKey();
  box.enrol(phone);
  const way = new DirectBoxWay(box.known(), phone, c, { fetch: box.fetcher });
  await way.open();
  box.forget(phone); // the owner removed this phone
  await assert.rejects(way.request("/kvm/status"), (e) => e instanceof DirectError && e.code === "UNKNOWN_PHONE" && !/token|KVM|lease/i.test(e.message));
  assert.deepEqual(box.got, []);

  // Another box answers at the box's Wi-Fi address (same phone enrolled there too):
  // it cannot prove it is box-1, so the phone sends it nothing.
  const other = fakeBox("box-2", [BOX_WIFI_ADDRESS]);
  other.enrol(phone);
  const fooled = new DirectBoxWay(box.known(), phone, c, { fetch: other.fetcher });
  await assert.rejects(fooled.request("/kvm/action", { method: "POST", body: "secret" }), (e) => e instanceof DirectError && e.code === "AWAY");
  assert.deepEqual(other.got, []);
  // The right id but another key (a copy of the box's name) fails the same way.
  const copy = fakeBox("box-1", [BOX_WIFI_ADDRESS]);
  copy.enrol(phone);
  await assert.rejects(new DirectBoxWay(box.known(), phone, c, { fetch: copy.fetcher }).open(), DirectError);

  const nowhere = fakeBox("box-1", []);
  await assert.rejects(new DirectBoxWay(nowhere.known(), phone, c, { fetch: nowhere.fetcher }).open(), (e) => e instanceof DirectError && e.code === "AWAY");
});

test("remembered boxes survive a failed refresh, and leave with the account", () => {
  const office: KnownBox = { id: "a", name: "Office PC", publicKey: "k1", addresses: ["192.168.1.40:18080"] };
  let known = rememberBox([], office);
  assert.deepEqual(known[0].addresses, ["192.168.1.40:18080", BOX_WIFI_ADDRESS]);
  known = rememberBox(known, { ...office, addresses: ["192.168.5.9:18080"] });
  assert.deepEqual(known[0].addresses, ["192.168.5.9:18080", "192.168.1.40:18080", BOX_WIFI_ADDRESS]);
  const many = rememberBox(known, { ...office, addresses: ["1", "2", "3", "4", "5", "6", "7"].map((n) => `10.0.0.${n}:18080`) });
  assert.equal(many[0].addresses.length, 6);
  assert.ok(many[0].addresses.includes(BOX_WIFI_ADDRESS));

  known = rememberBox(known, { id: "b", name: "Home PC", publicKey: "k2", addresses: [] });
  // No internet: the list did not come, or came empty. Nothing is forgotten.
  assert.equal(syncKnownBoxes(known, null), known);
  assert.equal(syncKnownBoxes(known, []), known);
  // The list came: names and addresses follow it, and a removed box is forgotten.
  const synced = syncKnownBoxes(known, [{ id: "a", name: "box", alias: "Front desk", host: "192.168.7.7", port: 18080 }]);
  assert.deepEqual(synced, [{ id: "a", name: "Front desk", publicKey: "k1", addresses: ["192.168.7.7:18080", "192.168.5.9:18080", "192.168.1.40:18080", BOX_WIFI_ADDRESS] }]);
});

test("Home shows remembered boxes with no internet, in plain words", () => {
  const known: KnownBox[] = [{ id: "a", name: "Office PC", publicKey: "k", addresses: [] }, { id: "b", name: "Home PC", publicKey: "k", addresses: [] }];
  assert.deepEqual(homeTiles([], known, new Set(["a"])), [
    { id: "a", name: "Office PC", state: "direct", text: "Connected directly, no internet" },
    { id: "b", name: "Home PC", state: "offline", text: "Box offline" },
  ]);
  const listed = [{ id: "a", name: "box", alias: "Front desk", online: true }, { id: "c", name: "Mac", online: false }];
  assert.deepEqual(homeTiles(listed, known, new Set(["a", "c"])).map((t) => `${t.id} ${t.name} ${t.state}`),
    ["a Front desk online", "c Mac direct", "b Home PC offline"]);
  for (const t of homeTiles(listed, known, new Set(["b"]))) assert.ok(!/kvm|lease|token/i.test(t.text));
});

test("the box's network answer is read safely", () => {
  assert.equal(parseBoxNetwork(null), null);
  assert.equal(parseBoxNetwork({ ok: false }), null);
  const view = parseBoxNetwork({
    ok: true, at: 5, using: "sim", online: true,
    links: [{ name: "eth0", kind: "cable", role: "home", state: "connected", address: "192.168.1.40", internet: true }, { name: "x", kind: "bluetooth" }, "junk"],
    hotspot: { active: true, ssid: "Yaver-A1B2", address: "10.42.0.1" }, pcPort: { present: true, connected: false },
    wifi: [{ ssid: "Home", signal: 71, locked: true, current: false }, { ssid: "" }],
    neighbours: [{ ip: "10.43.0.25", mac: "aa:bb:cc:00:00:02", link: "eth1", side: "pc" }, { ip: "1.2.3.4", side: "moon" }],
  })!;
  assert.equal(view.links.length, 1);
  assert.deepEqual(view.wifi, [{ ssid: "Home", signal: 71, locked: true, current: false }]);
  assert.deepEqual(view.neighbours.map((n) => n.side), ["pc", "home"]);
  assert.equal(networkSummary(view), "Online by SIM");
  const empty = parseBoxNetwork({ ok: true, using: "satellite", hotspot: { active: true } })!;
  assert.deepEqual([empty.using, empty.links.length, empty.hotspot.address, empty.pcPort.present], ["none", 0, "10.42.0.1", false]);
  assert.equal(networkSummary(empty), "No internet. The box's own Wi-Fi is on.");
  assert.equal(networkSummary({ ...view, using: "wifi", online: false }), "Connected by Wi-Fi, but without internet");
});
