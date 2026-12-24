// The owner's phone and its box with no internet, for example on the box's own
// Wi-Fi. The phone proves every request with a key the box recorded while both
// were online; the key itself is never sent. Protocol: desktop/agent/box_direct.go.
// No phone libraries in here, so the tests run this in plain Node.
import type { BoxWay } from "./boxAccess";

export interface DirectCrypto {
  random(n: number): Uint8Array;
  sha512(data: Uint8Array): Uint8Array;
  x25519(secret: Uint8Array, theirPublic: Uint8Array): Uint8Array;
  /** NaCl secretbox. */
  seal(key: Uint8Array, nonce: Uint8Array, plain: Uint8Array): Uint8Array;
}
/** A box this phone may use without the internet. Nothing in it is secret. */
export interface KnownBox { id: string; name: string; publicKey: string; addresses: string[] }
/** The phone's own key. secretKey stays in the phone's secure storage. */
export interface PhoneKey { id: string; secretKey: string; publicKey: string }

/** Every box has this address on its own Wi-Fi. */
export const BOX_WIFI_ADDRESS = "10.42.0.1:18080";
const LABEL = "yaver-box-direct-v1";
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export class DirectError extends Error {
  readonly code: "AWAY" | "UNKNOWN_PHONE";
  constructor(code: "AWAY" | "UNKNOWN_PHONE") {
    super(code === "UNKNOWN_PHONE"
      ? "This box does not know this phone yet. Open the PC once while the phone and the box have internet."
      : "The box did not answer. Join the box's Wi-Fi, or check its power.");
    this.code = code;
  }
}

export function toBase64(raw: Uint8Array, url = false): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 3) {
    const n = (raw[i] << 16) | ((raw[i + 1] ?? 0) << 8) | (raw[i + 2] ?? 0);
    out += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < raw.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < raw.length ? B64[n & 63] : "=");
  }
  return url ? out.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : out;
}
export function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  const out = new Uint8Array(Math.floor(clean.length * 3 / 4));
  for (let i = 0, at = 0; i < clean.length; i += 4) {
    const v = [0, 1, 2, 3].map((k) => (i + k < clean.length ? B64.indexOf(clean[i + k]) : 0));
    if (v.some((x) => x < 0)) throw new Error("not base64");
    const n = (v[0] << 18) | (v[1] << 12) | (v[2] << 6) | v[3];
    for (const byte of [n >> 16, (n >> 8) & 255, n & 255]) if (at < out.length) out[at++] = byte;
  }
  return out;
}
const utf8 = (text: string) => new TextEncoder().encode(text);
const hex = (raw: Uint8Array) => Array.from(raw, (b) => b.toString(16).padStart(2, "0")).join("");
function join(a: Uint8Array, b: Uint8Array) { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; }

/** HMAC-SHA-512, cut to 32 bytes. */
export function mac32(c: DirectCrypto, key: Uint8Array, text: string): Uint8Array {
  const block = new Uint8Array(128);
  block.set(key.length > 128 ? c.sha512(key) : key);
  const inner = c.sha512(join(block.map((b) => b ^ 0x36), utf8(text)));
  return c.sha512(join(block.map((b) => b ^ 0x5c), inner)).subarray(0, 32);
}

export interface SessionKeys { mac: Uint8Array; seal: Uint8Array }
/** The keys of one session: they fit this box, this phone and these two fresh numbers only. */
export function sessionKeys(c: DirectCrypto, shared: Uint8Array, deviceId: string, phoneId: string, phoneNonce: string, boxNonce: string): SessionKeys {
  const about = `|${deviceId}|${phoneId}|${phoneNonce}|${boxNonce}`;
  return { mac: mac32(c, shared, `${LABEL}|mac${about}`), seal: mac32(c, shared, `${LABEL}|seal${about}`) };
}
export const boxProof = (c: DirectCrypto, keys: SessionKeys, sid: string) => toBase64(mac32(c, keys.mac, `box|${sid}`), true);
export const framePass = (c: DirectCrypto, keys: SessionKeys, sid: string) => toBase64(mac32(c, keys.mac, `frame|${sid}`).subarray(0, 18), true);
export function requestProof(c: DirectCrypto, keys: SessionKeys, sid: string, n: number, method: string, target: string, body: string): string {
  return `${sid}.${n}.${toBase64(mac32(c, keys.mac, `req|${method}|${target}|${n}|${hex(c.sha512(utf8(body)))}`), true)}`;
}
/** What the phone sends is sealed: typed text never crosses the Wi-Fi in the clear. */
export function sealBody(c: DirectCrypto, keys: SessionKeys, text: string): string {
  const nonce = c.random(24);
  return toBase64(join(nonce, c.seal(keys.seal, nonce, utf8(text))));
}

interface Session { address: string; sid: string; keys: SessionKeys; n: number }
type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
export interface DirectOptions {
  fetch?: Fetcher;
  /** Called when a new session began, so pictures get their new address. */
  onSession?: () => void;
  /** The box ends a session after 3 quiet minutes. 0 = the caller keeps it alive. */
  keepAliveMs?: number;
}

/** The way to my own box with no internet. */
export class DirectBoxWay implements BoxWay {
  private session: Session | null = null;
  private opening: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly box: KnownBox;
  private readonly phone: PhoneKey;
  private readonly c: DirectCrypto;
  private readonly options: DirectOptions;
  constructor(box: KnownBox, phone: PhoneKey, c: DirectCrypto, options: DirectOptions = {}) {
    this.box = box; this.phone = phone; this.c = c; this.options = options;
  }

  /** The address that answered, or "" before open(). */
  get address() { return this.session?.address ?? ""; }

  /** Tries every address the phone remembers; the first real answer wins. Only the real box can pass: it must prove it has the box's key. */
  open(): Promise<void> {
    this.opening ??= this.connect().finally(() => { this.opening = null; });
    return this.opening;
  }
  private async connect(): Promise<void> {
    this.session = null;
    // All remembered addresses at once: on the box's own Wi-Fi only the last one answers.
    let unknown = false, left = this.box.addresses.length;
    this.session = await new Promise<Session | null>((done) => {
      if (!left) done(null);
      for (const address of this.box.addresses) {
        this.openAt(address).then(done, (e) => {
          unknown = unknown || (e instanceof DirectError && e.code === "UNKNOWN_PHONE");
          if (--left === 0) done(null);
        });
      }
    });
    if (!this.session) throw new DirectError(unknown ? "UNKNOWN_PHONE" : "AWAY");
    if (this.options.keepAliveMs && !this.timer) {
      this.timer = setInterval(() => { void this.request("/box/direct/ping").catch(() => {}); }, this.options.keepAliveMs);
    }
    this.options.onSession?.();
  }
  private async openAt(address: string): Promise<Session> {
    const phoneNonce = toBase64(this.c.random(16), true);
    const res = await this.send(`http://${address}/box/direct/open`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone: this.phone.id, nonce: phoneNonce }),
    }, 2500);
    const reply = await res.json().catch(() => null) as { sid?: string; nonce?: string; proof?: string; deviceId?: string; code?: string } | null;
    if (res.status === 403 && reply?.code === "BOX_PHONE_UNKNOWN") throw new DirectError("UNKNOWN_PHONE");
    if (!res.ok || !reply?.sid || !reply.nonce || !reply.proof) throw new DirectError("AWAY");
    const shared = this.c.x25519(fromBase64(this.phone.secretKey), fromBase64(this.box.publicKey));
    if (shared.every((b) => b === 0)) throw new DirectError("AWAY");
    const keys = sessionKeys(this.c, shared, this.box.id, this.phone.id, phoneNonce, reply.nonce);
    // Something else at this address, or another box: it cannot make this proof.
    if (reply.proof !== boxProof(this.c, keys, reply.sid)) throw new DirectError("AWAY");
    return { address, sid: reply.sid, keys, n: 0 };
  }

  async request(path: string, init: RequestInit = {}, timeoutMs = 15000): Promise<Response> {
    if (!this.session) await this.open();
    const res = await this.once(path, init, timeoutMs);
    if (res.status !== 401) return res;
    await this.open(); // the box ended the session, or was restarted
    return this.once(path, init, timeoutMs);
  }
  private once(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const s = this.session!;
    if (init.body != null && typeof init.body !== "string") throw new Error("only text can be sent to the box this way");
    const method = (init.method ?? "GET").toUpperCase();
    const body = init.body ? sealBody(this.c, s.keys, init.body) : "";
    const headers: Record<string, string> = {
      ...(init.headers as Record<string, string>), Authorization: `YaverBox ${requestProof(this.c, s.keys, s.sid, ++s.n, method, path, body)}`,
    };
    if (body) headers["X-Yaver-Box-Sealed"] = "1";
    return this.send(`http://${s.address}${path}`, { ...init, method, headers, body: body || undefined }, timeoutMs);
  }

  /** Pictures only. The viewer cannot sign, so it gets a pass that lives as long as the session. */
  frameUrl(): string {
    const s = this.session;
    return s ? `http://${s.address}/capture/frame.jpg?ybd=${s.sid}.frame.${framePass(this.c, s.keys, s.sid)}` : "";
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.session) void this.once("/box/direct/close", { method: "POST" }, 3000).catch(() => {});
    this.session = null;
  }

  private async send(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), timeoutMs);
    try { return await (this.options.fetch ?? fetch)(url, { ...init, signal: stop.signal }); } finally { clearTimeout(timer); }
  }
}

/** Adds or renews one box. Its newest addresses come first; the box's own Wi-Fi is always among them. */
export function rememberBox(known: KnownBox[], box: KnownBox): KnownBox[] {
  const old = known.find((k) => k.id === box.id);
  const addresses = [...new Set([...box.addresses, ...(old?.addresses ?? []), BOX_WIFI_ADDRESS].filter(Boolean))].slice(0, 6);
  if (!addresses.includes(BOX_WIFI_ADDRESS)) addresses[addresses.length - 1] = BOX_WIFI_ADDRESS;
  return [...known.filter((k) => k.id !== box.id), { ...box, addresses }];
}

export interface ListedBox { id: string; name: string; alias?: string; host?: string; port?: number }
/** After a device list came from our server. null or empty = it did not come: keep everything.
 *  A box that is no longer in the account is forgotten. */
export function syncKnownBoxes(known: KnownBox[], listed: ListedBox[] | null): KnownBox[] {
  if (!listed?.length) return known;
  return known.flatMap((k) => {
    const d = listed.find((x) => x.id === k.id);
    if (!d) return [];
    const now = d.host && d.port ? [`${d.host}:${d.port}`] : [];
    return rememberBox([k], { ...k, name: d.alias || d.name || k.name, addresses: now })[0];
  });
}

export interface HomeTile { id: string; name: string; state: "online" | "direct" | "offline"; text: string }
/** Home: boxes from our server, plus remembered boxes when the server cannot be asked. */
export function homeTiles(listed: (ListedBox & { online: boolean })[], known: KnownBox[], direct: ReadonlySet<string>): HomeTile[] {
  const tile = (id: string, name: string, online: boolean): HomeTile => online
    ? { id, name, state: "online", text: "Box online" }
    : direct.has(id) ? { id, name, state: "direct", text: "Connected directly, no internet" }
      : { id, name, state: "offline", text: "Box offline" };
  return [
    ...listed.map((d) => tile(d.id, d.alias || d.name, d.online)),
    ...known.filter((k) => !listed.some((d) => d.id === k.id)).map((k) => tile(k.id, k.name, false)),
  ];
}
