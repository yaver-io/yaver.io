// The gate in front of every box name.
//
// Pure: no Worker globals in here, so `node --test` runs the same code that is
// deployed. It holds PUBLIC keys only. It cannot make a grant; it can only say
// no. Every no is the same 404 with the same body, whatever the reason.
//
// The box checks the grant again by itself (docs/BOX_REMOTE_PATH.md 5.2), so
// the grant header is forwarded untouched. Nothing the gate adds is something
// the box may trust.
//
// Grant encoding (pinned by signin/testdata/grant_vectors.json):
//   token  = "v1." + b64url(payloadJSON) + "." + b64url(signature)
//   signed = ASCII "yaver-box-grant-v1." + b64url(payloadJSON), Ed25519
//   valid  when issuedAt - skew <= now < expiresAt, lifetime <= max

export const GRANT_HEADER = "x-yaver-box-grant";
export const NOT_FOUND_BODY = '{"error":"not_found"}\n';

const GRANT_DOMAIN = "yaver-box-grant-v1.";
const GRANT_MAX_LENGTH = 2048;
const LABEL = /^[0-9a-f]{32}$/;

// The only paths that go to a box. Mirrors boxIngressPath in signin/provider.go
// and boxDirectMay in desktop/agent/box_direct.go. The box still decides per
// route and per role.
export const BOX_PATHS = /^\/(kvm\/|capture\/frame\.jpg$|box\/network$|box\/direct\/)/;

// A credential in a URL ends up in logs. Such a request is refused outright.
const URL_CREDENTIALS = new Set(["token", "access_token", "grant", "ticket", "__rp"]);

// Headers a caller could set to look like the gate or like a local caller.
const STRIPPED = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "forwarded", "x-yaver-gate"];

export interface ClosedList {
  /** true when the key ("box:<id>" or "share:<id>") is on the closed list. */
  has(key: string): Promise<boolean>;
}

export interface GateConfig {
  /** The zone used only for boxes; a box name is "<label>.<zone>". */
  zone: string;
  /** Ed25519 public keys, base64url. Two, so the signing key can be rotated. */
  publicKeys: string[];
  skewSeconds: number;
  maxLifetimeSeconds: number;
}

export interface Grant {
  boxId: string;
  label: string;
  userId: string;
  role: "owner" | "guest";
  shareId: string;
  clientKey: string;
  issuedAt: number;
  expiresAt: number;
}

export type Decision = { ok: true; grant: Grant } | { ok: false; reason: string };

function fromB64url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  try {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

const keyCache = new Map<string, Promise<CryptoKey>>();

function importKey(text: string): Promise<CryptoKey> {
  let key = keyCache.get(text);
  if (!key) {
    const raw = fromB64url(text);
    if (!raw || raw.length !== 32) return Promise.reject(new Error("a grant public key is not 32 bytes in base64url"));
    key = crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
    keyCache.set(text, key);
  }
  return key;
}

/** The box label of a host name, or null when the host is not a box name. */
export function labelOf(host: string, zone: string): string | null {
  const name = host.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  const tail = "." + zone.toLowerCase();
  if (!zone || !name.endsWith(tail)) return null;
  const label = name.slice(0, -tail.length);
  return LABEL.test(label) ? label : null;
}

function isGrant(g: any): g is Grant {
  const text = (v: unknown) => typeof v === "string";
  const whole = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v);
  if (!g || typeof g !== "object" || Array.isArray(g)) return false;
  if (!text(g.boxId) || !text(g.label) || !text(g.userId) || !text(g.shareId) || !text(g.clientKey)) return false;
  if (!whole(g.issuedAt) || !whole(g.expiresAt)) return false;
  if (g.boxId === "" || g.userId === "") return false;
  if (g.role === "owner") return g.shareId === "";
  if (g.role === "guest") return g.shareId !== "";
  return false;
}

export interface GateRequest {
  host: string;
  pathname: string;
  searchParams: URLSearchParams;
  headers: Headers;
}

/** Decides one request. The reason of a no is for tests and logs, never for the caller. */
export async function decide(req: GateRequest, cfg: GateConfig, closed: ClosedList, nowSeconds: number): Promise<Decision> {
  const no = (reason: string): Decision => ({ ok: false, reason });

  const label = labelOf(req.host, cfg.zone);
  if (!label) return no("host");
  if (!BOX_PATHS.test(req.pathname)) return no("path");
  for (const name of req.searchParams.keys()) {
    if (URL_CREDENTIALS.has(name.toLowerCase())) return no("credential_in_url");
  }

  // The grant comes in its header and nowhere else.
  const token = req.headers.get(GRANT_HEADER);
  if (!token) return no("no_grant");
  if (token.length > GRANT_MAX_LENGTH) return no("bad_format");
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return no("bad_format");
  const signature = fromB64url(parts[2]);
  const payload = fromB64url(parts[1]);
  if (!signature || signature.length !== 64 || !payload) return no("bad_format");

  // Signature first, over the bytes as received; only then is the payload read.
  const signed = new TextEncoder().encode(GRANT_DOMAIN + parts[1]);
  let verified = false;
  for (const text of cfg.publicKeys) {
    if (await crypto.subtle.verify({ name: "Ed25519" }, await importKey(text), signature, signed)) {
      verified = true;
      break;
    }
  }
  if (!verified) return no("bad_signature");

  let grant: unknown;
  try {
    grant = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload));
  } catch {
    return no("bad_payload");
  }
  if (!isGrant(grant)) return no("bad_payload");

  if (nowSeconds < grant.issuedAt - cfg.skewSeconds || nowSeconds >= grant.expiresAt) return no("time");
  if (grant.expiresAt - grant.issuedAt > cfg.maxLifetimeSeconds) return no("time");

  // A grant opens one box name only: the one it was issued for.
  if (grant.label !== label) return no("label");

  // Removed box, removed share. If the list cannot be read, the answer is no.
  try {
    if (await closed.has("box:" + grant.boxId)) return no("box_closed");
    if (grant.role === "guest" && (await closed.has("share:" + grant.shareId))) return no("share_closed");
  } catch {
    return no("closed_list_unreadable");
  }
  return { ok: true, grant };
}

export function notFound(): Response {
  return new Response(NOT_FOUND_BODY, {
    status: 404,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/** What goes on to the box: the caller's request, minus what could impersonate the gate. */
export function forwardHeaders(incoming: Headers): Headers {
  const out = new Headers(incoming);
  for (const name of STRIPPED) out.delete(name);
  for (const name of [...out.keys()]) {
    if (name.toLowerCase().startsWith("x-yaver-gate-")) out.delete(name);
  }
  // A user's sign-in never goes to a box through a carrier. Other schemes stay:
  // the box's own per-request proof travels in Authorization.
  const auth = out.get("authorization");
  if (auth && /^bearer\s/i.test(auth.trim())) out.delete("authorization");
  // Through the tunnel every request reaches the box from 127.0.0.1. This says
  // it did not start there. The value is set here, never taken from the caller.
  out.set("x-forwarded-for", incoming.get("cf-connecting-ip") || "unknown");
  out.set("x-yaver-gate", "1");
  return out;
}

export type Forward = (request: Request) => Promise<Response>;

export async function handle(request: Request, cfg: GateConfig, closed: ClosedList, forward: Forward, nowSeconds: number): Promise<Response> {
  let decision: Decision;
  try {
    const url = new URL(request.url);
    decision = await decide(
      { host: url.host, pathname: url.pathname, searchParams: url.searchParams, headers: request.headers },
      cfg,
      closed,
      nowSeconds,
    );
  } catch (err) {
    // A gate that cannot decide says no.
    console.error("box-gate: could not decide:", err instanceof Error ? err.message : "error");
    return notFound();
  }
  if (!decision.ok) return notFound();
  try {
    return await forward(new Request(request, { headers: forwardHeaders(request.headers) }));
  } catch {
    // Only a caller with a valid grant for this box can see this.
    return new Response('{"error":"box_unreachable"}\n', {
      status: 502,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
}

export interface KVNamespaceLike {
  get(key: string): Promise<string | null>;
}

export function kvClosedList(kv: KVNamespaceLike): ClosedList {
  return { has: async (key) => (await kv.get(key)) !== null };
}

export interface GateEnv {
  BOX_ZONE?: string;
  GRANT_PUBLIC_KEYS?: string;
  BOX_CLOSED?: KVNamespaceLike;
}

/** Reads the Worker's settings. Throws when one is missing: the gate then answers 404 to all. */
export function configFromEnv(env: GateEnv): { cfg: GateConfig; closed: ClosedList } {
  const zone = (env.BOX_ZONE || "").trim().toLowerCase().replace(/^\.+|\.+$/g, "");
  const publicKeys = (env.GRANT_PUBLIC_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean);
  if (!zone || zone.includes("<")) throw new Error("BOX_ZONE is not set");
  if (publicKeys.length === 0 || publicKeys.length > 2 || publicKeys.some((k) => k.includes("<"))) {
    throw new Error("GRANT_PUBLIC_KEYS must hold one or two public keys");
  }
  if (!env.BOX_CLOSED) throw new Error("the BOX_CLOSED list is not bound");
  return { cfg: { zone, publicKeys, skewSeconds: 30, maxLifetimeSeconds: 300 }, closed: kvClosedList(env.BOX_CLOSED) };
}
