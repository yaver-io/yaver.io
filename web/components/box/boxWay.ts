// The way from this browser to a box.
//
// My own box: the dashboard's own AgentClient, nothing new. It tries the
// same-origin /d/<id> proxy, then the relays with the account's relay password,
// then a tunnel, then the local network, and signs every request with the
// signed-in user's sign-in (web/lib/agent-client.ts).
//
// A box somebody shared with me: always through our servers, with a pass that
// opens only that box (mobile/src/lib/boxAccess.ts SharedBoxWay). My own
// sign-in never goes to it. The pass travels in request headers only, never in
// an address.

import { agentClientPool, type RelayServer } from "@/lib/agent-client";
import { CONVEX_URL } from "@/lib/constants";
import type { Device } from "@/lib/use-devices";
import { controlProblem, type ControlProblem } from "@/lib/boxLive";
import { accessMessage, ticketNeedsRenewal } from "@/lib/boxMore";
import { storedPrivateVpsAddress } from "@/lib/privateVps";
import { sharedAskWay } from "@/lib/sharedAsk";

/** What the PC pages need from a connection to a box. AgentClient is one. */
export interface BoxLine {
  agentFetch(path: string, init?: RequestInit): Promise<Response>;
  readonly isConnected: boolean;
  /** Set when requests travel through our servers (pictures come slower). */
  readonly activeRelayUrl: string | null;
  on(event: "connectionState", callback: (state: string) => void): () => void;
}

const SERVER_WAIT_MS = 10_000;

export class BoxError extends Error {
  readonly problem: ControlProblem;
  constructor(problem: ControlProblem) {
    super(problem.message);
    this.problem = problem;
  }
}

export const asProblem = (e: unknown): ControlProblem => (e instanceof BoxError ? e.problem : controlProblem(null));

/** Relay list plus this account's relay password, read the way the dashboard does. */
async function loadRelays(token: string): Promise<RelayServer[]> {
  let relays: RelayServer[] = [];
  try {
    const res = await fetch(`${CONVEX_URL}/config`, { signal: AbortSignal.timeout(SERVER_WAIT_MS) });
    if (res.ok) relays = (await res.json()).relayServers || [];
    const settings = await fetch(`${CONVEX_URL}/settings`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(SERVER_WAIT_MS) });
    if (settings.ok) {
      const body = await settings.json();
      const password = body.settings?.relayPassword || body.relayPassword;
      if (password) relays = relays.map((r) => ({ ...r, password }));
    }
  } catch {
    // Without the list the client still tries the proxy, a tunnel and the local network.
  }
  return relays;
}

/** Connects to the box, or returns the connection that is already open. */
export async function openBox(device: Device, token: string): Promise<BoxLine> {
  const relays = await loadRelays(token);
  if (relays.length > 0) agentClientPool.setRelayServersOnAll(relays);
  const client = agentClientPool.get(device.id);
  if (!client.isConnected) {
    const tunnelUrls = Array.from(new Set([...(device.publicEndpoints ?? []), ...(device.tunnelUrl ? [device.tunnelUrl] : [])]));
    await client.connect(device.host, device.port, token, device.id, { tunnelUrls });
  }
  return client;
}

export function closeBox(deviceId: string): void {
  agentClientPool.forget(deviceId);
}

// ── A box somebody shared with me ───────────────────────────────────────────

/** One question to our account server about shared PCs (web/app/api/box).
 *  With a private server saved in this browser the sign-in belongs to that
 *  server and is never sent to this site (lib/sharedAsk.ts): nothing is asked. */
export async function askAboutShared(token: string, body: { do: "for_me" | "accept" | "unshare" | "ticket"; id?: string; deviceId?: string }): Promise<any> {
  const way = sharedAskWay(storedPrivateVpsAddress());
  if (way.kind === "none") throw new BoxError({ code: "PRIVATE_SERVER", message: way.sentence, retry: false });
  let status = 0;
  let reply: any = null;
  try {
    const res = await fetch(way.url, {
      method: "POST", cache: "no-store", signal: AbortSignal.timeout(SERVER_WAIT_MS + 2000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    status = res.status;
    reply = await res.json().catch(() => null);
  } catch {
    throw new BoxError({ code: "OFFLINE", message: accessMessage("OFFLINE"), retry: true });
  }
  if (status >= 200 && status < 300 && reply?.ok) return reply;
  const code = status === 401 ? "SIGNED_OUT" : typeof reply?.code === "string" ? reply.code : "OFFLINE";
  throw new BoxError({ code, message: accessMessage(code), retry: code === "OFFLINE" });
}

class SharedLine implements BoxLine {
  private ticket = "";
  private until = 0;
  private relay = "";
  private readonly deviceId: string;
  private readonly token: string;
  constructor(deviceId: string, token: string) { this.deviceId = deviceId; this.token = token; }

  get isConnected() { return this.relay !== ""; }
  get activeRelayUrl() { return this.relay || null; }
  on() { return () => {}; }

  /** Finds one of our servers that reaches the box. */
  async open(): Promise<void> {
    await this.renew();
    let relays: RelayServer[] = [];
    try {
      const res = await fetch(`${CONVEX_URL}/config`, { signal: AbortSignal.timeout(SERVER_WAIT_MS) });
      if (res.ok) relays = (await res.json()).relayServers || [];
    } catch { /* told below: no way to the box */ }
    for (const r of relays) {
      const base = String(r.httpUrl || "").replace(/\/+$/, "");
      if (!base.startsWith("https://")) continue;
      const res = await this.once(base, "/health", { signal: AbortSignal.timeout(8000) }).catch(() => null);
      if (res?.ok) { this.relay = base; return; }
      // The box itself says when the pass is no longer good.
      if (res && (res.status === 401 || res.status === 403)) throw new BoxError(controlProblem({ code: "KVM_ACCESS_ENDED" }));
    }
    throw new BoxError(controlProblem(null));
  }

  async agentFetch(path: string, init: RequestInit = {}): Promise<Response> {
    if (!this.relay) await this.open();
    else if (ticketNeedsRenewal(this.until, Date.now())) await this.renew();
    return this.once(this.relay, path, init);
  }

  private async renew(): Promise<void> {
    const r = await askAboutShared(this.token, { do: "ticket", deviceId: this.deviceId });
    this.ticket = String(r.ticket ?? "");
    this.until = Number(r.expiresAt) || 0;
    if (!this.ticket) throw new BoxError({ code: "OFFLINE", message: accessMessage("OFFLINE"), retry: true });
  }

  private once(base: string, path: string, init: RequestInit): Promise<Response> {
    return fetch(`${base}/d/${encodeURIComponent(this.deviceId)}${path}`, {
      ...init, cache: "no-store",
      headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${this.ticket}`, "X-Relay-Password": this.ticket },
    });
  }
}

/** Connects to a box that was shared with the signed-in user. */
export async function openSharedBox(deviceId: string, token: string): Promise<BoxLine> {
  const line = new SharedLine(deviceId, token);
  await line.open();
  return line;
}

/** One request to the box. Answers the parsed body, or throws a BoxError that
 *  already carries the sentence to show. */
export async function boxAsk(
  client: BoxLine, path: string, init: { method: "GET" | "POST" | "DELETE"; body?: unknown } = { method: "GET" }, timeoutMs = 15000,
): Promise<any> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), timeoutMs);
  let parsed: unknown = null;
  let ok = false;
  try {
    const res = await client.agentFetch(path, {
      method: init.method,
      signal: stop.signal,
      cache: "no-store",
      ...(init.body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) }),
    });
    parsed = await res.json().catch(() => null);
    ok = res.ok;
  } catch (e) {
    throw e instanceof BoxError ? e : new BoxError(controlProblem(null));
  } finally {
    clearTimeout(timer);
  }
  if (!ok) throw new BoxError(controlProblem(parsed));
  return parsed;
}

/** One request to the box where the page needs the box's own answer also when
 *  it says no (for example 409 with a sentence to ask about). Never throws:
 *  status 0 means no answer came in time. */
export async function boxAskRaw(
  client: BoxLine, path: string, init: { method: "GET" | "POST" | "DELETE"; body?: unknown } = { method: "GET" }, timeoutMs = 15000,
): Promise<{ status: number; body: unknown }> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), timeoutMs);
  try {
    const res = await client.agentFetch(path, {
      method: init.method,
      signal: stop.signal,
      cache: "no-store",
      ...(init.body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  } finally {
    clearTimeout(timer);
  }
}

/** One still picture of the PC's screen, as a local picture address. The
 *  caller gives the address back with URL.revokeObjectURL. */
export async function boxFrame(client: BoxLine, timeoutMs = 5000): Promise<string> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), timeoutMs);
  try {
    const res = await client.agentFetch(`/capture/frame.jpg?t=${Date.now()}`, { signal: stop.signal, cache: "no-store" });
    if (!res.ok) throw new Error("no picture");
    const blob = await res.blob();
    if (!blob.size) throw new Error("no picture");
    return URL.createObjectURL(blob);
  } finally {
    clearTimeout(timer);
  }
}

/** Single pictures are big: slower when they travel through our servers. */
export function framePauseMs(client: BoxLine): number {
  return client.activeRelayUrl ? 700 : 120;
}
