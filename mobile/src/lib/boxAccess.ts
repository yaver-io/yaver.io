// Boxes and people: our server's /box route, and the way to a box that somebody
// else shared with me. For such a box the phone holds a ticket that opens only
// that box. My own sign-in never goes to it.

export interface BoxPerson { id: string; email: string; joined: boolean }
export interface Invitation { id: string; name: string; owner: string }
export interface SharedBox { shareId: string; deviceId: string; name: string; owner: string; online: boolean }
export interface Allowance { leftGb: number; monthlyGb: number; packGb: number; until: number }
export interface PowerState {
  pc: "on" | "off" | "unknown"; cable: boolean; mac?: string;
  canOn: boolean; canForce: boolean; canRestart: boolean; doing?: string; problem?: string;
}
export type PowerDo = "on" | "off" | "restart" | "force_off";

const FAILED: Record<string, string> = {
  BAD_EMAIL: "Check the e-mail address.",
  YOURSELF: "This is your own address. You already have access.",
  TOO_MANY: "A box can be shared with up to 20 people.",
  NOT_YOUR_BOX: "Only the owner of this box can do that.",
  NO_INVITATION: "This invitation is no longer open.",
  NO_ACCESS: "You no longer have access to this box.",
  SIGNED_OUT: "Sign in again.",
  NO_EMAIL: "This account has no e-mail address. Sign in with the address the invitation was sent to.",
  LINK_NOT_SENT: "The link was not sent. Try again in a minute.",
};
const SERVER_MS = 15000;
export class AccessError extends Error {
  readonly code: string;
  constructor(code: string) { super(FAILED[code] ?? "No connection. Check the phone's internet and try again."); this.code = code; }
}

export async function askBoxServer<T>(site: string, token: string | null, body: object): Promise<T> {
  let res: Response;
  let reply: any = null;
  // Never waits for ever: a fetch has no time limit of its own.
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), SERVER_MS);
  try {
    res = await fetch(`${site}/box`, {
      method: "POST", headers: { Authorization: `Bearer ${token ?? ""}`, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: stop.signal,
    });
    reply = await res.json().catch(() => null);
  } catch { throw new AccessError("OFFLINE"); } finally { clearTimeout(timer); }
  if (!res.ok || !reply?.ok) throw new AccessError(res.status === 401 ? "SIGNED_OUT" : reply?.code ?? "OFFLINE");
  return reply as T;
}

/** Invitations show only for an address that was confirmed. This sends the
 *  confirmation link again. "already" = the address is confirmed by now. */
export async function sendProofLink(site: string, token: string | null): Promise<"sent" | "already"> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), SERVER_MS);
  let res: Response;
  let reply: any = null;
  try {
    res = await fetch(`${site}/auth/verify-email/request`, {
      method: "POST", headers: { Authorization: `Bearer ${token ?? ""}`, "Content-Type": "application/json" }, body: "{}", signal: stop.signal,
    });
    reply = await res.json().catch(() => null);
  } catch { throw new AccessError("OFFLINE"); } finally { clearTimeout(timer); }
  if (res.status === 401) throw new AccessError("SIGNED_OUT");
  if (reply?.alreadyVerified) return "already";
  if (!res.ok || !reply?.ok) throw new AccessError(reply?.error === "NO_EMAIL_ON_ACCOUNT" ? "NO_EMAIL" : "LINK_NOT_SENT");
  return "sent";
}

/** What Home says while invitations are hidden. */
export function proofLine(email: string | null | undefined): { title: string; text: string } {
  return {
    title: "Confirm your e-mail address",
    text: email
      ? `Invitations to other people's PCs show after that. Open the link we sent to ${email}.`
      : "Invitations to other people's PCs show after that. Open the link we sent you.",
  };
}

const FRESH_MS = 3 * 60_000;
/** Same rule as for own boxes: a recent heartbeat, or a live line to our relay. */
export function boxOnline(b: { isOnline?: boolean; lastHeartbeat?: number; relayConnected?: boolean; lastTunnelEvent?: { online?: boolean } }, now: number): boolean {
  return Boolean(b.relayConnected || b.lastTunnelEvent?.online || (b.isOnline && now - (b.lastHeartbeat ?? 0) < FRESH_MS));
}

export async function boxesForMe(site: string, token: string | null, now = Date.now()) {
  const r = await askBoxServer<{ boxes: any[]; invitations: Invitation[]; needsProof: boolean }>(site, token, { do: "for_me" });
  return {
    invitations: r.invitations, needsProof: r.needsProof,
    boxes: r.boxes.map((b): SharedBox => ({ shareId: b.shareId, deviceId: b.deviceId, name: b.name, owner: b.owner, online: boxOnline(b, now) })),
  };
}

export interface BoxWay {
  request(path: string, init?: RequestInit, timeoutMs?: number): Promise<Response>;
  frameUrl(): string;
}

/** The way to somebody else's box: always through our relay, always with the ticket. */
export class SharedBoxWay implements BoxWay {
  private ticket = "";
  private until = 0;
  private relay = "";
  private readonly deviceId: string;
  private readonly site: string;
  private readonly token: () => string | null;
  private readonly relays: () => string[];
  constructor(deviceId: string, site: string, token: () => string | null, relays: () => string[]) {
    this.deviceId = deviceId; this.site = site; this.token = token; this.relays = relays;
  }

  /** Finds a relay that reaches the box. Throws an AccessError when none does. */
  async open(): Promise<void> {
    await this.renew();
    for (const relay of this.relays()) {
      this.relay = relay.replace(/\/+$/, "");
      const res = await this.once("/health", {}, 8000).catch(() => null);
      if (res?.ok) return;
    }
    this.relay = "";
    throw new AccessError("OFFLINE");
  }
  async request(path: string, init: RequestInit = {}, timeoutMs = 15000): Promise<Response> {
    if (!this.relay) await this.open();
    else if (this.until - Date.now() < 10 * 60_000) await this.renew();
    return this.once(path, init, timeoutMs);
  }
  frameUrl() {
    const t = encodeURIComponent(this.ticket);
    return `${this.relay}/d/${encodeURIComponent(this.deviceId)}/capture/frame.jpg?token=${t}&__rp=${t}`;
  }
  private async renew() {
    const r = await askBoxServer<{ ticket: string; expiresAt: number }>(this.site, this.token(), { do: "ticket", deviceId: this.deviceId });
    this.ticket = r.ticket;
    this.until = r.expiresAt;
  }
  private async once(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), timeoutMs);
    try {
      return await fetch(`${this.relay}/d/${encodeURIComponent(this.deviceId)}${path}`, {
        ...init, signal: stop.signal,
        headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${this.ticket}`, "X-Relay-Password": this.ticket },
      });
    } finally { clearTimeout(timer); }
  }
}

/** Why the list of my boxes did not come, in plain words. "" = it came. */
export function listProblem(error: string | null | undefined): string {
  if (!error || !/request failed/i.test(error)) return "";
  const status = error.match(/HTTP (\d{3})/)?.[1];
  if (status === "401" || status === "403") return "Your boxes did not load. Sign in again.";
  if (status) return `Your boxes did not load. Our server answered with an error (${status}). Try again in a minute.`;
  return "Your boxes did not load. Check the phone's internet.";
}
