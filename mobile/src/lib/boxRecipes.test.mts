import test from "node:test";
import assert from "node:assert/strict";
import { activityLabel, boxRecipes, followRun, type BoxAsk, type BoxRun } from "./boxRecipes.ts";

test("activity label", () => {
  assert.equal(activityLabel({ picture: false, kind: "none" }), "");
  assert.equal(activityLabel({ picture: true, kind: "picture", activity: "idle", idleSec: 720 }), "Still for 12 min");
  assert.equal(activityLabel({ picture: true, kind: "picture", activity: "busy", busySec: 40 }), "Busy for 40 s");
  assert.equal(activityLabel({ picture: true, kind: "picture", activity: "idle", idleSec: 7500 }), "Still for 2 h 5 min");
});

test("requests go to the box's routes", async () => {
  const seen: string[] = [];
  const ask: BoxAsk = async (path, init) => { seen.push(`${init.method} ${path} ${JSON.stringify(init.body ?? null)}`); return {}; };
  await boxRecipes.run(ask, "claude-terminal");
  await boxRecipes.type(ask, "hello");
  await boxRecipes.stopProcess(ask, 4312, { force: true, sure: true });
  await boxRecipes.setKeepUp(ask, { keepOn: true });
  assert.deepEqual(seen, [
    'POST /kvm/run {"recipe":"claude-terminal"}',
    'POST /kvm/run {"text":"hello"}',
    'POST /kvm/processes/stop {"pid":4312,"force":true,"sure":true}',
    'POST /kvm/keepup {"keepOn":true}',
  ]);
});

test("followRun ends with the run", async () => {
  const states: BoxRun["state"][] = ["running", "running", "done"];
  const ask: BoxAsk = async () => ({ run: { id: "r", recipe: "x", label: "X", state: states.shift(), step: 1, steps: 1 } });
  const steps: string[] = [];
  const last = await followRun(ask, (r) => steps.push(r.state), 1);
  assert.equal(last.state, "done");
  assert.deepEqual(steps, ["running", "running", "done"]);
});

test("AI presets: id, line, warning, calls", async () => {
  const { boxAi, presetId, presetLine, presetWarning, aiStartId } = await import("./boxRecipes.ts");
  assert.equal(presetId("Claude, remote"), "claude-remote");
  assert.equal(presetId("Claude, remote", ["claude-remote"]), "claude-remote-2");
  assert.equal(presetId("ÇĞ"), "preset");
  const tools = [{ id: "claude", label: "Claude", desktop: true, canSkip: true, canRemote: true }];
  const p = { id: "c", label: "C", tool: "claude", where: "terminal" as const, skip: true, remote: true, name: "pc" };
  assert.equal(presetLine(p, tools), "Claude in a terminal · remote as pc · no permission questions");
  assert.match(presetWarning(p), /without permission questions/);
  assert.equal(presetWarning({ id: "d", label: "D", tool: "claude", where: "desktop" }), "");
  assert.equal(aiStartId(p), "ai:c");
  const calls: any[] = [];
  const ask: BoxAsk = async (path, init) => { calls.push([path, init.method, init.body]); return { started: false, command: "claude" } as any; };
  await boxAi.start(ask, "c");
  await boxAi.start(ask, "c", true);
  await boxAi.save(ask, [p]);
  assert.deepEqual(calls[0], ["/kvm/ai/start", "POST", { preset: "c", sure: false }]);
  assert.deepEqual(calls[1][2], { preset: "c", sure: true });
  assert.deepEqual(calls[2], ["/kvm/ai", "POST", { presets: [p] }]);
});
