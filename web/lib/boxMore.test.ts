// Run from web/: node --experimental-strip-types --test lib/boxMore.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACCESS_OFFLINE, MORE_KEYS, accessMessage, boxOnline, elapsedLabel, keepEvents, keepPcLine, keySpoken, presetLine,
  processHeads, processRows, sharedAskBody, sharedFromReply, startId, startList, startQuestion, stopQuestion, ticketNeedsRenewal,
} from "./boxMore.ts";
import { controlProblem } from "./boxLive.ts";

test("the key row has every function key once, and no key twice", () => {
  const keys = MORE_KEYS.map((k) => k.key);
  for (let n = 1; n <= 12; n++) assert.ok(keys.includes(`f${n}`), `f${n}`);
  for (const k of ["up", "down", "left", "right", "enter", "tab"]) assert.ok(keys.includes(k), k);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(keySpoken("up", "↑"), "Arrow up");
  assert.equal(keySpoken("f2", "F2"), "F2");
});

test("a wait shows minutes and seconds", () => {
  assert.equal(elapsedLabel(0), "0:00");
  assert.equal(elapsedLabel(7_900), "0:07");
  assert.equal(elapsedLabel(75_000), "1:15");
  assert.equal(elapsedLabel(-5), "0:00");
});

test("only rows with a real number and a name are shown", () => {
  const rows = processRows({ rows: [
    { pid: 4321, cpu: "12.5", mem: "310", name: " chrome " },
    { pid: 0, cpu: "1", mem: "1", name: "idle" },
    { pid: "77", cpu: 3, mem: 4, name: "node" },
    { pid: 12.5, name: "half" },
    { pid: 99, name: "  " },
    { pid: 123456789, name: "too big" },
    null,
  ] });
  assert.deepEqual(rows, [{ pid: 4321, name: "chrome", cpu: "12.5", mem: "310" }, { pid: 77, name: "node", cpu: "3", mem: "4" }]);
  assert.deepEqual(processRows(null), []);
  assert.deepEqual(processRows({ rows: "x" }), []);
  assert.deepEqual(processHeads({ cpuUnit: "s", memUnit: "MB" }), { cpu: "Processor time (s)", mem: "Memory (MB)" });
  assert.deepEqual(processHeads({ cpuUnit: "%", memUnit: "%" }), { cpu: "Processor (%)", mem: "Memory (%)" });
});

test("stopping a program always shows the exact command first", () => {
  const row = { pid: 4321, cpu: "", mem: "", name: "chrome" };
  const q = stopQuestion(row, "Stop-Process -Id 4321", false);
  assert.equal(q?.title, "Stop chrome?");
  assert.equal(q?.typed, "Stop-Process -Id 4321");
  assert.equal(q?.yes, "Stop it");
  assert.equal(stopQuestion(row, "kill -9 4321", true)?.yes, "Force stop");
  // No command from the box: nothing to say yes to, so nothing is sent.
  assert.equal(stopQuestion(row, "", false), null);
  assert.equal(stopQuestion(row, undefined, false), null);
  assert.equal(stopQuestion(row, "   ", true), null);
});

test("the box's reasons for no list have their own sentences", () => {
  assert.match(controlProblem({ error: "KVM_READ_EMPTY: the list is not on the picture" }).message, /signed in/);
  assert.match(controlProblem({ error: "KVM_READ_UNAVAILABLE: no reader" }).message, /cannot read text/);
  assert.match(controlProblem({ error: "KVM_RUN_STOPPED: " }).message, /stopped before it finished/);
  assert.equal(controlProblem({ error: "KVM_RUN_BUSY: still typing" }).retry, false);
});

test("keep it running: the PC line and the start list", () => {
  assert.equal(keepPcLine({ pc: "off" }), "The PC is off.");
  assert.equal(keepPcLine({ pc: "unknown" }), "The box can't see whether the PC is on.");
  assert.equal(keepPcLine({ pc: "on" }), "The PC is on.");
  assert.equal(keepPcLine({ pc: "on", upSec: 30 }), "The PC is on, for 1 min.");
  assert.equal(keepPcLine({ pc: "on", upSec: 7300 }), "The PC is on, for 2 h.");
  assert.equal(keepPcLine({ pc: "on", upSec: 3 * 86400 }), "The PC is on, for 3 days.");
  assert.equal(startId({ id: "claude-remote" }), "ai:claude-remote");
  assert.deepEqual(startList(undefined, { id: "a" }, true), ["ai:a"]);
  assert.deepEqual(startList(["ai:a", "ai:b"], { id: "a" }, true), ["ai:b", "ai:a"]);
  assert.deepEqual(startList(["ai:a", "ai:b"], { id: "a" }, false), ["ai:b"]);
  assert.deepEqual(keepEvents({ events: [1, 2, 3, 4, 5, 6, 7].map((at) => ({ at, what: `e${at}` })) }).map((e) => e.at), [7, 6, 5, 4, 3]);
  assert.deepEqual(keepEvents(null), []);
});

test("a way to start a tool: its line and its question", () => {
  const tools = [{ id: "claude", label: "Claude" }];
  const p = { id: "c", label: "Claude, remote", tool: "claude", where: "terminal" as const, remote: true, name: "office", skip: true, dir: "~/work" };
  assert.equal(presetLine(p, tools), "Claude in a terminal · remote as office · no permission questions · ~/work");
  assert.equal(presetLine({ id: "d", label: "D", tool: "claude", where: "desktop" }, tools), "Claude desktop program");
  assert.equal(presetLine({ id: "x", label: "X", tool: "custom", where: "terminal", custom: "htop" }, tools), "htop");
  const q = startQuestion(p, "claude --remote office");
  assert.equal(q.title, "Start Claude, remote?");
  assert.equal(q.typed, "claude --remote office");
  assert.match(q.warn, /without permission questions/);
  const desk = startQuestion({ id: "d", label: "Claude Desktop", tool: "claude", where: "desktop" }, "");
  assert.equal(desk.typed, undefined);
  assert.match(desk.warn, /PC's search/);
  assert.match(startQuestion({ id: "x", label: "X", tool: "custom", where: "terminal", custom: "htop" }, "htop").warn, /as it is/);
});

test("a shared PC is online by the same rule as an own one", () => {
  const now = 1_000_000_000;
  assert.equal(boxOnline({ isOnline: true, lastHeartbeat: now - 60_000 }, now), true);
  assert.equal(boxOnline({ isOnline: true, lastHeartbeat: now - 4 * 60_000 }, now), false);
  assert.equal(boxOnline({ isOnline: false, relayConnected: true }, now), true);
  assert.equal(boxOnline({ lastTunnelEvent: { online: true } }, now), true);
  assert.equal(boxOnline({}, now), false);
});

test("the server's answer becomes shared PCs and invitations; broken rows are dropped", () => {
  const now = 1_000_000_000;
  const got = sharedFromReply({
    boxes: [
      { shareId: "s1", deviceId: "d1", name: "office", owner: "Ada", isOnline: true, lastHeartbeat: now },
      { shareId: "s2", deviceId: "", name: "no id" },
      { shareId: "s3", deviceId: "d3" },
      "x",
    ],
    invitations: [{ id: "i1", name: "lab", owner: "Bo" }, { name: "no id" }],
  }, now);
  assert.deepEqual(got.boxes, [
    { shareId: "s1", deviceId: "d1", name: "office", owner: "Ada", online: true },
    { shareId: "s3", deviceId: "d3", name: "PC", owner: "the owner", online: false },
  ]);
  assert.deepEqual(got.invitations, [{ id: "i1", name: "lab", owner: "Bo" }]);
  assert.deepEqual(sharedFromReply(null, now), { boxes: [], invitations: [] });
});

test("refusals from our server have plain sentences", () => {
  assert.equal(accessMessage("NO_ACCESS"), "You no longer have access to this PC.");
  assert.equal(accessMessage("SIGNED_OUT"), "Sign in again.");
  assert.equal(accessMessage("SOMETHING_NEW"), ACCESS_OFFLINE);
  assert.equal(accessMessage(undefined), ACCESS_OFFLINE);
});

test("a browser may only ask about PCs shared with it", () => {
  assert.deepEqual(sharedAskBody({ do: "for_me", extra: 1 }), { do: "for_me" });
  assert.deepEqual(sharedAskBody({ do: "ticket", deviceId: "d1", id: "x" }), { do: "ticket", deviceId: "d1" });
  assert.deepEqual(sharedAskBody({ do: "accept", id: "i1" }), { do: "accept", id: "i1" });
  assert.deepEqual(sharedAskBody({ do: "unshare", id: "s1" }), { do: "unshare", id: "s1" });
  // Sharing, the people list, checking a pass and video allowance are not for this page.
  for (const what of ["share", "people", "check_ticket", "allowance", "ice", "", undefined]) {
    assert.equal(sharedAskBody({ do: what, deviceId: "d1", id: "i1", email: "a@b.c" }), null, String(what));
  }
  assert.equal(sharedAskBody({ do: "ticket" }), null);
  assert.equal(sharedAskBody({ do: "accept", id: "x".repeat(129) }), null);
  assert.equal(sharedAskBody(null), null);
});

test("a guest's pass is renewed ten minutes before it ends", () => {
  const now = 1_000_000;
  assert.equal(ticketNeedsRenewal(now + 11 * 60_000, now), false);
  assert.equal(ticketNeedsRenewal(now + 9 * 60_000, now), true);
  assert.equal(ticketNeedsRenewal(0, now), true);
  assert.equal(ticketNeedsRenewal(Number.NaN, now), true);
});
