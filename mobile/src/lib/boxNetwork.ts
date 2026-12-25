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

export interface NetworkLine { title: string; end: string; text?: string }
/** How the box is online now and where the PC's internet comes from, as rows.
 *  Only what the box reports: it does not count data and does not report its
 *  power supply, so neither is shown. */
export function networkLines(v: BoxNetworkView): NetworkLine[] {
  const by = { cable: "Network cable", wifi: "Wi-Fi", sim: "SIM", none: "Nothing" }[v.using];
  const wifiName = v.using === "wifi" ? v.wifi.find((w) => w.current && !w.ssid.startsWith("Yaver-"))?.ssid : undefined;
  const sim = v.links.find((l) => l.kind === "sim");
  const pcText = !v.pcPort.connected
    ? (v.pcPort.present ? "No cable from the box to the PC is in use" : "The box has no free network port for the PC")
    : !v.online ? "The box has no internet now, so the PC has none"
      : v.using === "sim" ? "The PC's downloads and updates use your SIM data" : undefined;
  return [
    { title: "Online by", end: by, text: v.using === "none" ? (v.hotspot.active ? "The box's own Wi-Fi is on" : undefined) : wifiName },
    { title: "Internet", end: v.online ? "Works" : "No internet" },
    { title: "SIM", end: sim ? (sim.state === "connected" ? "Ready" : "Plugged in") : "None", text: sim ? undefined : "Optional: plug in a USB SIM stick" },
    { title: "The PC's internet", end: v.pcPort.connected ? "From the box" : "Not from the box", text: pcText },
  ];
}
