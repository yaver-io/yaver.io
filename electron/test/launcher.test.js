"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { Launcher } = require("../src/launcher");

const read = (name) => readFileSync(join(__dirname, "..", "src", name), "utf8");

function make(options) {
  const did = [];
  const files = new Set(options.files || []);
  const launcher = new Launcher({
    home: options.platform === "win32" ? "C:\\Users\\a" : "/home/a",
    env: {},
    exists: (file) => files.has(file),
    protocolApp: (url) => ((options.protocols || []).includes(url) ? "App" : ""),
    openPath: async (file) => { did.push(["path", file]); return options.problem || ""; },
    openUrl: async (url) => { did.push(["url", url]); },
    spawn: async (file, args) => { did.push(["spawn", file, ...args]); return { ok: true }; },
    ...options,
  });
  return { launcher, did };
}
const installed = (launcher) => launcher.list().filter((p) => p.installed).map((p) => p.id);

test("Mac: opens the apps and runs Claude in Terminal", async () => {
  const { launcher, did } = make({ platform: "darwin", files: ["/Applications/Claude.app", "/opt/homebrew/bin/claude"], protocols: ["codex://"] });
  assert.deepEqual(installed(launcher), ["claude", "codex", "terminal", "claude-terminal"]);
  for (const id of ["claude", "codex", "terminal", "claude-terminal"]) assert.deepEqual(await launcher.open(id), { ok: true });
  assert.deepEqual(did, [
    ["path", "/Applications/Claude.app"], ["url", "codex://"],
    ["path", "/System/Applications/Utilities/Terminal.app"],
    ["spawn", "/usr/bin/open", "-a", "Terminal", "/opt/homebrew/bin/claude"],
  ]);
  // The Mac App Store version may not start a program inside Terminal.
  assert.ok(!installed(make({ platform: "darwin", sandboxed: true, files: ["/opt/homebrew/bin/claude"] }).launcher).includes("claude-terminal"));
});

test("Windows: Windows Terminal when it is there, the old console when not", async () => {
  const wt = "C:\\Local\\Microsoft\\WindowsApps\\wt.exe";
  const claude = "C:\\Users\\a\\.local\\bin\\claude.exe";
  const npm = "C:\\Roaming\\npm\\claude.cmd";
  const env = { LOCALAPPDATA: "C:\\Local", APPDATA: "C:\\Roaming", SystemRoot: "C:\\Windows" };
  const modern = make({ platform: "win32", env, files: [wt, claude], protocols: ["claude://"] });
  assert.deepEqual(installed(modern.launcher), ["claude", "terminal", "claude-terminal"]);
  await modern.launcher.open("claude-terminal");
  assert.deepEqual(modern.did, [["spawn", wt, "-d", "C:\\Users\\a", claude]]);
  const old = make({ platform: "win32", env, files: [npm] });
  await old.launcher.open("terminal");
  await old.launcher.open("claude-terminal");
  assert.deepEqual(old.did, [
    ["spawn", "C:\\Windows\\System32\\conhost.exe", "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"],
    ["spawn", "C:\\Windows\\System32\\conhost.exe", "C:\\Windows\\System32\\cmd.exe", "/k", npm],
  ]);
});

test("Linux: takes the terminal it finds, and says so when there is none", async () => {
  const { launcher, did } = make({ platform: "linux", env: { PATH: "/usr/bin" }, files: ["/usr/bin/gnome-terminal", "/usr/bin/claude"] });
  await launcher.open("terminal");
  await launcher.open("claude-terminal");
  assert.deepEqual(did, [["spawn", "/usr/bin/gnome-terminal"], ["spawn", "/usr/bin/gnome-terminal", "--", "/usr/bin/claude"]]);
  assert.deepEqual(installed(make({ platform: "linux", files: [] }).launcher), []);
});

test("a problem is said in words, and only known programs open", async () => {
  const { launcher, did } = make({ platform: "darwin", files: ["/Applications/Claude.app"], problem: "damaged" });
  assert.equal((await launcher.open("claude")).error, "Claude did not open: damaged");
  assert.equal((await launcher.open("codex")).error, "Codex is not installed on this PC.");
  for (const id of ["/bin/sh", "__proto__", "", undefined]) assert.equal((await launcher.open(id)).ok, false);
  assert.equal(did.length, 1);
});

test("the launcher is the first window, and only it may open programs", () => {
  const main = read("main.js");
  const ready = main.slice(main.indexOf("app.whenReady()"), main.indexOf('app.on("before-quit"'));
  assert.match(ready, /if \(!launchHidden\) showLauncher\(\)/);
  assert.match(main, /event\.sender !== launcherWindow\.webContents/);
  assert.equal((main.match(/"yaver:launcher-/g) || []).length, (main.match(/\{ fromLauncher\(event\); return/g) || []).length);
  assert.doesNotMatch(read("preload.js"), /launcher/);
  assert.match(read("launcher.html"), /default-src 'none'/);
});
