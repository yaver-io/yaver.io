// Run from web/: node --experimental-strip-types --test lib/boxPresets.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EMPTY_PRESET, NOT_SAID, autoStartQuestion, draftProblem, keepQuestion, needsYes, presetId, removePreset, savePreset, savedList,
  setAutoStart, toolsFromReply, withDesktop, withRemote, withTool, type PresetBox,
} from "./boxPresets.ts";
import type { AiPreset, YesNo } from "./boxMore.ts";

const TOOLS = toolsFromReply([
  { id: "claude", label: "Claude", desktop: true, canSkip: true, canRemote: true },
  { id: "codex", label: "Codex", desktop: true, canSkip: true, canRemote: false },
  { id: "opencode", label: "opencode", desktop: false, canSkip: false, canRemote: false },
  null, { label: "no id" },
]);
const PLAIN: AiPreset = { id: "claude", label: "Claude", tool: "claude", where: "terminal" };
const RISKY: AiPreset = { id: "claude-fast", label: "Claude fast", tool: "claude", where: "terminal", skip: true };
const LINE = "claude --dangerously-skip-permissions";

/** A box that remembers what it was told, in order. */
function fakeBox(opts: { yes?: boolean; command?: unknown; failCommand?: boolean } = {}) {
  const log: string[] = [];
  const asked: YesNo[] = [];
  let presets: AiPreset[] = [];
  let starts: string[] = [];
  const box: PresetBox = {
    save: async (list) => { presets = list; log.push(`save:${list.map((p) => p.id + (p.skip ? "!" : "")).join(",")}`); },
    setStarts: async (list) => { starts = list; log.push(`starts:${list.join(",")}`); },
    command: async (id) => { log.push(`command:${id}`); if (opts.failCommand) throw new Error("no answer"); return "command" in opts ? opts.command : LINE; },
    confirm: async (q) => { asked.push(q); log.push("ask"); return opts.yes !== false; },
  };
  return { box, log, asked, state: () => ({ presets, starts }) };
}

test("the tool list and ids", () => {
  assert.equal(TOOLS.length, 3);
  assert.equal(presetId("Claude, remote"), "claude-remote");
  assert.equal(presetId("Claude", ["claude", "claude-2"]), "claude-3");
  assert.equal(presetId("!!!"), "preset");
  assert.deepEqual(toolsFromReply("nope"), []);
});

test("choosing a tool switches off what it does not have", () => {
  const d: AiPreset = { ...EMPTY_PRESET, label: "x", skip: true, remote: true, name: "desk" };
  assert.deepEqual(withTool(d, TOOLS[1]), { id: "", label: "x", tool: "codex", where: "terminal", custom: undefined, skip: true, remote: false, name: "" });
  const o = withTool(d, TOOLS[2]);
  assert.equal(o.skip, false);
  assert.equal(o.remote, false);
  const desk = withDesktop({ ...d, dir: "~/work" }, true);
  assert.deepEqual([desk.where, desk.skip, desk.remote, desk.dir], ["desktop", false, false, ""]);
  assert.equal(withDesktop(desk, false).where, "terminal");
  assert.equal(withRemote(EMPTY_PRESET, true, "Front Desk PC").name, "front-desk-pc");
  assert.equal(withRemote({ ...EMPTY_PRESET, remote: true, name: "x" }, false, "a").name, "");
});

test("what cannot be saved is said in a sentence", () => {
  assert.equal(draftProblem({ ...EMPTY_PRESET, label: " " }, TOOLS, []), "Give it a name.");
  assert.equal(draftProblem({ ...EMPTY_PRESET, label: "ok" }, TOOLS, []), "");
  assert.match(draftProblem({ ...EMPTY_PRESET, label: "x".repeat(41) }, TOOLS, []), /40 characters/);
  assert.match(draftProblem({ ...EMPTY_PRESET, label: "a", remote: true, name: "has space" }, TOOLS, []), /letters, digits/);
  assert.equal(draftProblem({ ...EMPTY_PRESET, label: "a", remote: true, name: "desk-1" }, TOOLS, []), "");
  assert.match(draftProblem({ ...EMPTY_PRESET, label: "a", dir: 'x"; rm -rf ~' }, TOOLS, []), /will not type/);
  assert.match(draftProblem({ ...EMPTY_PRESET, label: "a", dir: "$(x)" }, TOOLS, []), /will not type/);
  assert.equal(draftProblem({ ...EMPTY_PRESET, label: "a", dir: "C:\\Users\\me\\work (2)" }, TOOLS, []), "");
  assert.match(draftProblem({ ...EMPTY_PRESET, label: "a", tool: "opencode", skip: true }, TOOLS, []), /permission questions/);
  assert.match(draftProblem({ ...EMPTY_PRESET, label: "a", tool: "nope" }, TOOLS, []), /Choose a tool/);
  const twelve = Array.from({ length: 12 }, (_, i) => ({ ...PLAIN, id: `p${i}` }));
  assert.match(draftProblem({ ...EMPTY_PRESET, label: "a" }, TOOLS, twelve), /twelve/);
  assert.equal(draftProblem({ ...twelve[0], label: "renamed" }, TOOLS, twelve), "");
});

test("the list that is sent", () => {
  const added = savedList([PLAIN], { ...EMPTY_PRESET, label: " Claude ", dir: " ~/work " });
  assert.deepEqual(added.one, { id: "claude-2", label: "Claude", tool: "claude", where: "terminal", dir: "~/work" });
  assert.deepEqual(added.list.map((p) => p.id), ["claude", "claude-2"]);
  const changed = savedList([PLAIN, RISKY], { ...RISKY, label: "Fast", skip: false });
  assert.deepEqual(changed.list, [PLAIN, { id: "claude-fast", label: "Fast", tool: "claude", where: "terminal" }]);
});

test("a plain entry is saved with no question", async () => {
  const f = fakeBox();
  const end = await savePreset([], [], { ...EMPTY_PRESET, label: "Claude" }, f.box);
  assert.equal(end.kind, "saved");
  assert.deepEqual(f.log, ["save:claude"]);
  assert.equal(needsYes(PLAIN), false);
});

test("no permission questions: kept only after a yes that shows the box's exact line", async () => {
  assert.equal(needsYes(RISKY), true);
  assert.equal(needsYes({ tool: "custom" }), true);
  const f = fakeBox({ yes: true });
  const end = await savePreset([PLAIN], [], { ...EMPTY_PRESET, label: "Claude fast", skip: true }, f.box);
  assert.equal(end.kind, "saved");
  assert.deepEqual(f.log, ["save:claude,claude-fast!", "command:claude-fast", "ask"]);
  assert.equal(f.asked[0].typed, LINE);
  assert.equal(f.asked[0].yes, "Keep it");
  assert.match(f.asked[0].warn, /without permission questions/);
  assert.match(f.asked[0].warn, /exactly this/);
  assert.deepEqual(f.state().presets.map((p) => p.id), ["claude", "claude-fast"]);
});

test("a no puts the list back as it was", async () => {
  const f = fakeBox({ yes: false });
  const end = await savePreset([PLAIN], [], { ...EMPTY_PRESET, label: "Claude fast", skip: true }, f.box);
  assert.deepEqual(end, { kind: "undone", message: "" });
  assert.deepEqual(f.state().presets, [PLAIN]);
  assert.equal(f.log.at(-1), "save:claude");
});

test("a box that does not say the line: nothing is kept, and there is no question to say yes to", async () => {
  for (const command of ["", "   ", undefined, 42]) {
    const f = fakeBox({ command });
    const end = await savePreset([PLAIN], [], { ...EMPTY_PRESET, label: "Claude fast", skip: true }, f.box);
    assert.deepEqual(end, { kind: "undone", message: NOT_SAID });
    assert.equal(f.asked.length, 0);
    assert.deepEqual(f.state().presets, [PLAIN]);
  }
  const f = fakeBox({ failCommand: true });
  await assert.rejects(savePreset([PLAIN], [], { ...EMPTY_PRESET, label: "Claude fast", skip: true }, f.box));
  assert.deepEqual(f.state().presets, [PLAIN]);
  assert.equal(keepQuestion(RISKY, ""), null);
  assert.equal(autoStartQuestion(RISKY, null), null);
});

test("an entry that starts by itself never does so between the save and the yes", async () => {
  const starts = ["ai:claude", "ai:claude-fast"];
  const before: AiPreset = { ...RISKY, skip: false };
  // Yes: taken out first, saved, asked, put back.
  let f = fakeBox({ yes: true });
  await savePreset([PLAIN, before], starts, RISKY, f.box);
  assert.deepEqual(f.log, ["starts:ai:claude", "save:claude,claude-fast!", "command:claude-fast", "ask", "starts:ai:claude,ai:claude-fast"]);
  // No: the earlier entry and its switch come back.
  f = fakeBox({ yes: false });
  await savePreset([PLAIN, before], starts, RISKY, f.box);
  assert.deepEqual(f.log, ["starts:ai:claude", "save:claude,claude-fast!", "command:claude-fast", "ask", "save:claude,claude-fast", "starts:ai:claude,ai:claude-fast"]);
  assert.deepEqual(f.state().presets, [PLAIN, before]);
});

test("starting by itself: a yes with the exact line for an entry without permission questions", async () => {
  let f = fakeBox({ yes: true });
  let r = await setAutoStart(["ai:claude"], RISKY, true, f.box);
  assert.deepEqual(r.starts, ["ai:claude", "ai:claude-fast"]);
  assert.deepEqual(f.log, ["command:claude-fast", "ask", "starts:ai:claude,ai:claude-fast"]);
  assert.equal(f.asked[0].typed, LINE);
  assert.match(f.asked[0].warn, /without asking you again/);

  f = fakeBox({ yes: false });
  r = await setAutoStart(["ai:claude"], RISKY, true, f.box);
  assert.deepEqual(r, { starts: null, message: "" });
  assert.ok(!f.log.some((l) => l.startsWith("starts:")));

  f = fakeBox({ command: "" });
  r = await setAutoStart([], RISKY, true, f.box);
  assert.deepEqual(r, { starts: null, message: NOT_SAID });
  assert.deepEqual(f.log, ["command:claude-fast"]);

  // Switching off, and a plain entry, ask nothing.
  f = fakeBox();
  assert.deepEqual((await setAutoStart(["ai:claude-fast"], RISKY, false, f.box)).starts, []);
  assert.deepEqual((await setAutoStart([], PLAIN, true, f.box)).starts, ["ai:claude"]);
  assert.deepEqual(f.log, ["starts:", "starts:ai:claude"]);
});

test("removing an entry also stops it from starting by itself", async () => {
  const f = fakeBox();
  await removePreset([PLAIN, RISKY], ["ai:claude", "ai:claude-fast"], "claude-fast", f.box);
  assert.deepEqual(f.log, ["starts:ai:claude", "save:claude"]);
});
