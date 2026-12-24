// What a box knows about its networks without asking anybody: GET /box/network
// (desktop/agent/box_network.go). The box never scans or probes for this.
import type { BoxWay } from "./boxAccess";

export type BoxLinkKind = "cable" | "wifi" | "sim";
export type BoxSide = "home" | "pc" | "own-wifi";
export interface BoxNetLink { name: string; kind: BoxLinkKind; role: BoxSide; state: string; address?: string; internet: boolean }
export interface BoxNetWifi { ssid: string; signal: number; locked: boolean; current: boolean }
export interface BoxNeighbour { ip: string; mac: string; link: string; side: BoxSide }
export interface BoxNetworkView {
  at: number;
  using: BoxLinkKind | "none";
  online: boolean;
  links: BoxNetLink[];
  hotspot: { active: boolean; ssid?: string; address: string };
  pcPort: { present: boolean; connected: boolean };
  wifi: BoxNetWifi[];
  neighbours: BoxNeighbour[];
}

const KINDS = ["cable", "wifi", "sim"];
const SIDES = ["home", "pc", "own-wifi"];
const text = (v: unknown) => (typeof v === "string" ? v : "");
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
const side = (v: unknown): BoxSide => (SIDES.includes(text(v)) ? text(v) as BoxSide : "home");

/** Reads the box's answer. Anything unexpected becomes a safe empty value; null = not an answer at all. */
export function parseBoxNetwork(raw: unknown): BoxNetworkView | null {
  const r = raw as Record<string, any> | null;
  if (!r || typeof r !== "object" || r.ok !== true) return null;
  return {
    at: Number(r.at) || 0,
    using: KINDS.includes(text(r.using)) ? r.using : "none",
    online: r.online === true,
    links: list(r.links).filter((l) => KINDS.includes(text(l.kind)) && text(l.name)).map((l) => ({
      name: text(l.name), kind: l.kind as BoxLinkKind, role: side(l.role), state: text(l.state), address: text(l.address) || undefined, internet: l.internet === true,
    })),
    hotspot: { active: r.hotspot?.active === true, ssid: text(r.hotspot?.ssid) || undefined, address: text(r.hotspot?.address) || "10.42.0.1" },
    pcPort: { present: r.pcPort?.present === true, connected: r.pcPort?.connected === true },
    wifi: list(r.wifi).filter((w) => text(w.ssid)).map((w) => ({ ssid: text(w.ssid), signal: Number(w.signal) || 0, locked: w.locked === true, current: w.current === true })),
    neighbours: list(r.neighbours).filter((n) => text(n.ip)).map((n) => ({ ip: text(n.ip), mac: text(n.mac), link: text(n.link), side: side(n.side) })),
  };
}

/** Asks the box. Works through any way to it: online, or directly on its own Wi-Fi. */
export async function boxNetwork(way: BoxWay, timeoutMs = 8000): Promise<BoxNetworkView> {
  const res = await way.request("/box/network", {}, timeoutMs);
  const view = res.ok ? parseBoxNetwork(await res.json().catch(() => null)) : null;
  if (!view) throw new Error(res.status === 404 ? "Update the box to see its network." : "The box did not answer. Check its power and Wi-Fi.");
  return view;
}

/** One line for the screen. */
export function networkSummary(v: BoxNetworkView): string {
  const by = { cable: "network cable", wifi: "Wi-Fi", sim: "SIM", none: "" }[v.using];
  if (v.using === "none") return v.hotspot.active ? "No internet. The box's own Wi-Fi is on." : "No internet.";
  return v.online ? `Online by ${by}` : `Connected by ${by}, but without internet`;
}
