import test from "node:test";
import assert from "node:assert/strict";
import { networkLines, parseBoxNetwork, type BoxNetworkView } from "./boxNetwork.ts";

// Shape from desktop/agent/box_network.go (boxNetView).
const view = (over: Record<string, unknown> = {}): BoxNetworkView => parseBoxNetwork({
  ok: true, at: 1, using: "wifi", online: true,
  links: [
    { name: "eth0", kind: "cable", role: "pc", state: "connected", internet: false },
    { name: "wlan0", kind: "wifi", role: "home", state: "connected", address: "192.168.1.20", internet: true },
  ],
  hotspot: { active: false, address: "10.42.0.1" }, pcPort: { present: true, connected: true },
  wifi: [{ ssid: "Home", signal: 70, locked: true, current: true }], neighbours: [], ...over,
})!;
const row = (v: BoxNetworkView, title: string) => networkLines(v).find((l) => l.title === title)!;

test("online by Wi-Fi, the PC gets its internet from the box", () => {
  const v = view();
  assert.deepEqual(row(v, "Online by"), { title: "Online by", end: "Wi-Fi", text: "Home" });
  assert.equal(row(v, "Internet").end, "Works");
  assert.deepEqual(row(v, "The PC's internet"), { title: "The PC's internet", end: "From the box", text: undefined });
  assert.equal(row(v, "SIM").end, "None");
});

test("on the SIM the PC's data use is said", () => {
  const v = view({ using: "sim", links: [{ name: "usb0", kind: "sim", role: "home", state: "connected", internet: true }] });
  assert.equal(row(v, "Online by").end, "SIM");
  assert.equal(row(v, "Online by").text, undefined);
  assert.equal(row(v, "SIM").end, "Ready");
  assert.match(row(v, "The PC's internet").text!, /SIM data/);
});

test("a SIM stick that is in but not in use", () => {
  const v = view({ links: [{ name: "usb0", kind: "sim", role: "home", state: "disconnected", internet: false }] });
  assert.equal(row(v, "SIM").end, "Plugged in");
});

test("the PC is not on the box", () => {
  assert.deepEqual(row(view({ pcPort: { present: true, connected: false } }), "The PC's internet"),
    { title: "The PC's internet", end: "Not from the box", text: "No cable from the box to the PC is in use" });
  assert.match(row(view({ pcPort: { present: false, connected: false } }), "The PC's internet").text!, /no free network port/);
});

test("no internet at the box is never shown as working", () => {
  const off = view({ online: false });
  assert.equal(row(off, "Internet").end, "No internet");
  assert.match(row(off, "The PC's internet").text!, /has none/);
  const none = view({ using: "none", online: false, hotspot: { active: true } });
  assert.deepEqual(row(none, "Online by"), { title: "Online by", end: "Nothing", text: "The box's own Wi-Fi is on" });
});

test("the box's own Wi-Fi name is not shown as the home Wi-Fi", () => {
  const v = view({ wifi: [{ ssid: "Yaver-1234", signal: 90, locked: true, current: true }] });
  assert.equal(row(v, "Online by").text, undefined);
});

test("only what the box reports: no data counter, no power supply, no forbidden words", () => {
  const all = JSON.stringify(networkLines(view()));
  assert.doesNotMatch(all, /\b(GB|MB|battery|mains|KVM|lease|token|agent|runner|session)\b/i);
});
