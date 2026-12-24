// The way from this browser to a box: the dashboard's own AgentClient, nothing
// new. It tries the same-origin /d/<id> proxy, then the relays with the
// account's relay password, then a tunnel, then the local network, and signs
// every request with the signed-in user's token (web/lib/agent-client.ts).

import { agentClientPool, type AgentClient, type RelayServer } from "@/lib/agent-client";
import { CONVEX_URL } from "@/lib/constants";
import type { Device } from "@/lib/use-devices";
import { controlProblem, type ControlProblem } from "@/lib/boxLive";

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
    const res = await fetch(`${CONVEX_URL}/config`);
    if (res.ok) relays = (await res.json()).relayServers || [];
    const settings = await fetch(`${CONVEX_URL}/settings`, { headers: { Authorization: `Bearer ${token}` } });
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
export async function openBox(device: Device, token: string): Promise<AgentClient> {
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

/** One request to the box. Answers the parsed body, or throws a BoxError that
 *  already carries the sentence to show. */
export async function boxAsk(
  client: AgentClient, path: string, init: { method: "GET" | "POST" | "DELETE"; body?: unknown } = { method: "GET" }, timeoutMs = 15000,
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
  } catch {
    throw new BoxError(controlProblem(null));
  } finally {
    clearTimeout(timer);
  }
  if (!ok) throw new BoxError(controlProblem(parsed));
  return parsed;
}

/** One still picture of the PC's screen, as a local picture address. The
 *  caller gives the address back with URL.revokeObjectURL. */
export async function boxFrame(client: AgentClient, timeoutMs = 5000): Promise<string> {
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
export function framePauseMs(client: AgentClient): number {
  return client.activeRelayUrl ? 700 : 120;
}
