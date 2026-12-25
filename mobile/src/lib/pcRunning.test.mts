import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { BoxProcessList } from "./boxRecipes.ts";
import {
  commandIsFor, elapsedLabel, isSystemProgram, nextSort, readNumber, readingLines, runningRows, stopQuestion, stoppedNote, usageLine,
} from "./pcRunning.ts";

const windows: BoxProcessList = {
  system: "windows", cpuUnit: "s", memUnit: "MB",
  rows: [
    { pid: 4120, cpu: "812", mem: "1340", name: "chrome" },
    { pid: 988, cpu: "l2", mem: "9O", name: "explorer" }, // read from a picture: l is 1, O is 0
    { pid: 7, cpu: "??", mem: "64", name: "odd" },
    { pid: 5500, cpu: "812", mem: "2100", name: "Code" },
    { pid: 0, cpu: "1", mem: "1", name: "broken" },
    { pid: 31, cpu: "3", mem: "5", name: "   " },
  ],
};

test("numbers read from a picture", () => {
  assert.equal(readNumber("12"), 12);
  assert.equal(readNumber("l2"), 12);
  assert.equal(readNumber("9O"), 90);
  assert.equal(readNumber("3,5"), 3.5);
  assert.equal(readNumber("1.234,5"), 1234.5);
  assert.equal(readNumber("1,234.5"), 1234.5);
  assert.ok(Number.isNaN(readNumber("??")));
  assert.ok(Number.isNaN(readNumber("")));
});

test("rows: unreadable ones dropped, sorted, ties keep the box's order", () => {
  const byCpu = runningRows(windows);
  assert.deepEqual(byCpu.map((r) => r.pid), [4120, 5500, 988, 7]); // not-a-number sorts last
  assert.deepEqual(runningRows(windows, "mem").map((r) => r.pid), [5500, 4120, 988, 7]);
  assert.deepEqual(runningRows(windows, "name").map((r) => r.name), ["chrome", "Code", "explorer", "odd"]);
  assert.equal(byCpu[2].line, "12 s of processor time · 90 MB memory");
  assert.equal(byCpu[2].system, true);
  assert.equal(byCpu[0].system, false);
  assert.equal(byCpu[3].cpu, "??"); // shown as the box read it
  assert.deepEqual(runningRows({ ...windows, rows: undefined as any }), []);
});

test("units follow the PC's system", () => {
  assert.equal(usageLine({ pid: 1, cpu: "3.24", mem: "1,5", name: "x" }, { cpuUnit: "%", memUnit: "%" }), "3.2 % processor · 1.5 % memory");
  assert.equal(usageLine({ pid: 1, cpu: "812", mem: "1340", name: "x" }, { cpuUnit: "s", memUnit: "MB" }), "812 s of processor time · 1340 MB memory");
});

test("system programs are known per system", () => {
  assert.equal(isSystemProgram("Explorer.EXE", "windows"), true);
  assert.equal(isSystemProgram("explorer", "linux"), false);
  assert.equal(isSystemProgram("kernel_task", "mac"), true);
  assert.equal(isSystemProgram("claude", "mac"), false);
});

test("the wait says what happens and for how long", () => {
  assert.equal(elapsedLabel(7_400), "0:07");
  assert.equal(elapsedLabel(83_000), "1:23");
  assert.equal(elapsedLabel(-5), "0:00");
  const early = readingLines(7_000, { state: "running", step: 3, steps: 9, typed: "" });
  assert.equal(early.title, "Reading the list · 0:07");
  assert.match(early.text, /^Step 3 of 9\. The box opens a terminal/);
  assert.doesNotMatch(early.text, /longer than usual/);
  assert.match(readingLines(80_000, null).text, /longer than usual/);
  assert.doesNotMatch(readingLines(1_000, { state: "done", step: 9, steps: 9 }).text, /Step/);
});

test("the question shows exactly the command, and warns", () => {
  const row = runningRows(windows).find((r) => r.pid === 4120)!;
  const q = stopQuestion(row, "Stop-Process -Id 4120", false);
  assert.equal(q.title, "Stop chrome?");
  assert.equal(q.yes, "Stop");
  assert.ok(q.text.includes("\n\nStop-Process -Id 4120\n\n"));
  assert.match(q.text, /may be lost/);
  assert.doesNotMatch(q.text, /part of the PC's system/);
  const forced = stopQuestion(runningRows(windows).find((r) => r.pid === 988)!, "Stop-Process -Id 988 -Force", true);
  assert.equal(forced.yes, "Force stop");
  assert.ok(forced.text.includes("Stop-Process -Id 988 -Force"));
  assert.match(forced.text, /cannot save its work/);
  assert.match(forced.text, /part of the PC's system/);
});

test("a command for another program is never confirmed", () => {
  assert.equal(commandIsFor("kill -9 412", 412), true);
  assert.equal(commandIsFor("Stop-Process -Id 412 -Force", 412), true);
  assert.equal(commandIsFor("kill 4120", 412), false);
  assert.equal(commandIsFor("kill 1412", 412), false);
  assert.equal(commandIsFor("", 412), false);
  assert.equal(commandIsFor(undefined, 412), false);
});

test("after the stop the screen says what was typed", () => {
  assert.equal(stoppedNote("chrome", "kill 4120"), "The box typed: kill 4120\nRead the list again to see whether chrome is gone.");
  assert.equal(nextSort("cpu"), "mem");
  assert.equal(nextSort("name"), "cpu");
});

// Words the app never shows its user.
test("no forbidden words in what the user reads", () => {
  const source = fs.readFileSync(new URL("./pcRunning.ts", import.meta.url), "utf8");
  const said = [...source.matchAll(/[`"]([^`"\n]{12,})[`"]/g)].map((m) => m[1]).join("\n");
  assert.doesNotMatch(said, /\b(KVM|lease|token|agent|runner|session|AI)\b/i);
});

// The screen must ask the box first (no `sure`), show its command, and only then send `sure`.
test("the screen asks before it stops, and its route is open", () => {
  const screen = fs.readFileSync(new URL("../../app/pc-running.tsx", import.meta.url), "utf8");
  const plan = screen.indexOf("boxRecipes.stopProcess(ask, row.pid, { force })");
  const question = screen.indexOf("stopQuestion(row, plan.command, force)");
  const sure = screen.indexOf("boxRecipes.stopProcess(ask, row.pid, { force, sure: true })");
  assert.ok(plan > 0 && question > plan && sure > question, "plan, then the question, then sure");
  assert.match(screen, /commandIsFor\(plan\?\.command, row\.pid\)/);
  const routes = fs.readFileSync(new URL("./appRoutes.ts", import.meta.url), "utf8");
  assert.match(routes, /"\/pc-running"/);
});
