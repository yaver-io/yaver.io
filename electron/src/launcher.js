"use strict";

/**
 * The launcher: four programs, one press each. It opens them and does nothing
 * else. The window only ever sends one of the ids below; what runs is decided
 * here, never by the window.
 */

const fs = require("node:fs");
const path = require("node:path");

const PROGRAMS = [
  { id: "claude", name: "Claude" },
  { id: "codex", name: "Codex" },
  { id: "terminal", name: "Terminal" },
  { id: "claude-terminal", name: "Claude in Terminal" },
];

// lstat, because Windows' own shortcuts to Store programs cannot be opened as files.
function there(file) {
  try { fs.lstatSync(file); return true; } catch { return false; }
}

const LINUX_TERMINALS = [
  ["x-terminal-emulator", "-e"], ["gnome-terminal", "--"], ["konsole", "-e"],
  ["xfce4-terminal", "-x"], ["kitty", ""], ["alacritty", "-e"], ["xterm", "-e"],
];

class Launcher {
  /** protocolApp(url) → name or "", openPath(path) → "" or error, openUrl(url), spawn(file, args) → {ok, error} */
  constructor({ platform = process.platform, env = process.env, home, exists = there, sandboxed = false,
    protocolApp, openPath, openUrl, spawn }) {
    Object.assign(this, { platform, env, home, exists, sandboxed, protocolApp, openPath, openUrl, spawn });
    this.path = platform === "win32" ? path.win32 : path.posix;
  }

  first(files) { return files.find((file) => file && this.exists(file)) || ""; }

  onPath(name) {
    const folders = String(this.env.PATH || this.env.Path || "").split(this.platform === "win32" ? ";" : ":").filter(Boolean);
    return this.first(folders.map((folder) => this.path.join(folder, name)));
  }

  /** Returns how to open a program, or null when it is not on this PC. */
  find(id) {
    if (id === "claude" || id === "codex") return this.findApp(id, id === "claude" ? "Claude.app" : "Codex.app");
    if (id === "terminal") return this.findTerminal([]);
    if (id === "claude-terminal") {
      const claude = this.findClaudeCommand();
      return claude && !this.sandboxed ? this.findTerminal([claude]) : null;
    }
    return null;
  }

  findApp(id, bundle) {
    if (this.platform === "darwin") {
      const app = this.first([`/Applications/${bundle}`, this.path.join(this.home, "Applications", bundle)]);
      if (app) return { openPath: app };
    }
    return this.protocolApp(`${id}://`) ? { openUrl: `${id}://` } : null;
  }

  // An app started from the Dock or the Start menu does not get the terminal's PATH.
  findClaudeCommand() {
    if (this.platform === "win32") {
      return this.first([this.path.join(this.home, ".local", "bin", "claude.exe"),
        this.env.APPDATA && this.path.join(this.env.APPDATA, "npm", "claude.cmd")]) || this.onPath("claude.exe") || this.onPath("claude.cmd");
    }
    return this.first([this.path.join(this.home, ".local", "bin", "claude"),
      "/opt/homebrew/bin/claude", "/usr/local/bin/claude"]) || this.onPath("claude");
  }

  findTerminal(command) {
    if (this.platform === "darwin") {
      if (command.length) return { spawn: ["/usr/bin/open", ["-a", "Terminal", ...command]] };
      return { openPath: "/System/Applications/Utilities/Terminal.app" };
    }
    if (this.platform === "win32") {
      if (/\.cmd$/i.test(command[0] || "")) {
        command = [this.path.join(this.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"), "/k", ...command];
      }
      const wt = this.first([this.env.LOCALAPPDATA && this.path.join(this.env.LOCALAPPDATA, "Microsoft", "WindowsApps", "wt.exe")]);
      if (wt) return { spawn: [wt, ["-d", this.home, ...command]] };
      const system = this.path.join(this.env.SystemRoot || "C:\\Windows", "System32");
      const shell = this.path.join(system, "WindowsPowerShell", "v1.0", "powershell.exe");
      return { spawn: [this.path.join(system, "conhost.exe"), command.length ? command : [shell]] };
    }
    for (const [name, flag] of LINUX_TERMINALS) {
      const file = this.onPath(name);
      if (file) return { spawn: [file, command.length ? [flag, ...command].filter(Boolean) : []] };
    }
    return null;
  }

  list() {
    return PROGRAMS.map(({ id, name }) => ({ id, name, installed: Boolean(this.find(id)) }));
  }

  async open(id) {
    const program = PROGRAMS.find((item) => item.id === id);
    if (!program) return { ok: false, error: "Yaver does not know this program." };
    const way = this.find(id);
    if (!way) return { ok: false, error: `${program.name} is not installed on this PC.` };
    try {
      if (way.openPath) {
        const problem = await this.openPath(way.openPath);
        if (problem) throw new Error(problem);
      } else if (way.openUrl) {
        await this.openUrl(way.openUrl);
      } else {
        const done = await this.spawn(...way.spawn);
        if (!done?.ok) throw new Error(done?.error || "it did not start");
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: `${program.name} did not open: ${error?.message || error}` };
    }
  }
}

module.exports = { Launcher, PROGRAMS };
