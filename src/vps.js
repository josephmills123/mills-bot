"use strict";

// Saved servers, so "log into my VPS and fix X" is a real thing rather than a
// fresh ssh invocation assembled from memory every time.
//
// The shell tool can already run ssh, but each command is a new process: there
// is nowhere to keep the host, the key, or the password between calls, and the
// model ends up re-typing them (or forgetting them) mid-task. This keeps one
// small record per server in the person's own workspace and runs commands
// against it with the credentials attached.
//
// Credentials live in the workspace, which is private to the person and
// persisted, but is not a secret store: a key file is chmod 600 and a password
// is only ever passed through the environment, never on the command line
// where `ps` could read it.

const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const config = require("./config");

const TIMEOUT = 180000;
const NAME = /^[a-z0-9][a-z0-9._-]{0,40}$/i;

function dir(userId) {
  const target = path.join(config.userWorkspace(userId), ".vps");
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  return target;
}

function file(userId, name) {
  const clean = String(name || "").trim();
  if (!NAME.test(clean)) throw new Error("server name must be letters, digits, dot, dash or underscore");
  return path.join(dir(userId), clean + ".json");
}

function load(userId, name) {
  const target = file(userId, name);
  if (!fs.existsSync(target)) throw new Error(`no saved server called "${name}". add it first.`);
  return JSON.parse(fs.readFileSync(target, "utf8"));
}

function save(userId, name, entry) {
  const target = file(userId, name);
  fs.writeFileSync(target, JSON.stringify(entry, null, 2) + "\n", { mode: 0o600 });
  return target;
}

function deps() {
  const { execFileSync } = require("child_process");
  const has = (bin) => {
    try {
      execFileSync("sh", ["-c", `command -v ${bin}`], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };
  return { ssh: has("ssh"), sshpass: has("sshpass"), scp: has("scp") };
}

function sshArgs(entry) {
  const args = [
    "-p", String(entry.port || 22),
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", "ConnectTimeout=20",
    "-o", "ServerAliveInterval=15",
  ];
  if (entry.key) {
    const key = path.isAbsolute(entry.key) ? entry.key : path.resolve(entry.key);
    if (!fs.existsSync(key)) throw new Error(`key file not found: ${entry.key}`);
    try { fs.chmodSync(key, 0o600); } catch {}
    args.push("-i", key);
  }
  return args;
}

function exec(bin, args, entry, extraEnv = {}) {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      {
        timeout: TIMEOUT,
        maxBuffer: 16 * 1024 * 1024,
        env: {
          ...process.env,
          ...(entry.password ? { SSHPASS: entry.password } : {}),
          ...extraEnv,
        },
      },
      (error, stdout, stderr) => {
        const out = [stdout, stderr].filter(Boolean).join("\n").trim();
        if (error) {
          const reason = out || error.message;
          resolve(`failed (exit ${error.code || "?"}): ${reason.slice(0, 4000)}`);
          return;
        }
        resolve(out || "(no output)");
      }
    );
  });
}

async function runRemote(entry, command) {
  const tools = deps();
  if (!tools.ssh) return "ssh is not installed on this machine.";
  const base = sshArgs(entry);
  const target = `${entry.user}@${entry.host}`;
  if (entry.password) {
    if (!tools.sshpass) return "this server uses a password and sshpass is not installed here.";
    return exec("sshpass", ["-e", "ssh", ...base, target, command], entry);
  }
  return exec("ssh", [...base, target, command], entry);
}

async function transfer(entry, direction, local, remote) {
  const tools = deps();
  if (!tools.scp) return "scp is not installed on this machine.";
  const base = sshArgs(entry);
  const port = ["-P", String(entry.port || 22)];
  const target = `${entry.user}@${entry.host}:${remote}`;
  const args = direction === "put" ? [...port, ...base.filter((a, i, all) => !(a === "-p" || all[i - 1] === "-p")), local, target] : [...port, ...base.filter((a, i, all) => !(a === "-p" || all[i - 1] === "-p")), target, local];
  if (entry.password) {
    if (!tools.sshpass) return "this server uses a password and sshpass is not installed here.";
    return exec("sshpass", ["-e", "scp", ...args], entry);
  }
  return exec("scp", args, entry);
}

async function vps(userId, args) {
  const action = String(args.action || "list").trim().toLowerCase();

  if (action === "add" || action === "save") {
    const name = String(args.name || "").trim();
    const host = String(args.host || "").trim();
    if (!name || !host) return "error: give a name and a host, e.g. {action:\"add\", name:\"prod\", host:\"1.2.3.4\", user:\"root\", key:\"id_ed25519\"}";
    const entry = {
      host,
      user: String(args.user || "root").trim(),
      port: Number(args.port) || 22,
      key: args.key ? String(args.key) : null,
      password: args.password ? String(args.password) : null,
      added_at: new Date().toISOString(),
    };
    if (!entry.key && !entry.password) {
      return "error: give a private key path (key) or a password. without one ssh cannot log in unattended.";
    }
    save(userId, name, entry);
    return `saved ${name} → ${entry.user}@${entry.host}:${entry.port} (${entry.key ? "key" : "password"} auth)`;
  }

  if (action === "list") {
    const names = fs.readdirSync(dir(userId)).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
    if (!names.length) return "no saved servers yet. add one with action \"add\".";
    return names
      .map((name) => {
        const entry = load(userId, name);
        return `${name}: ${entry.user}@${entry.host}:${entry.port} (${entry.key ? "key" : "password"})`;
      })
      .join("\n");
  }

  if (action === "remove") {
    const target = file(userId, args.name);
    if (!fs.existsSync(target)) return "no such saved server.";
    fs.unlinkSync(target);
    return `removed ${args.name}.`;
  }

  if (action === "run" || action === "exec") {
    if (!args.name || !args.command) return "error: give name and command";
    const entry = load(userId, args.name);
    return runRemote(entry, String(args.command));
  }

  if (action === "put" || action === "get") {
    if (!args.name || !args.local || !args.remote) return "error: give name, local and remote";
    const entry = load(userId, args.name);
    const local = path.resolve(config.userWorkspace(userId), String(args.local));
    if (action === "put" && !fs.existsSync(local)) return `no such local file: ${args.local}`;
    return transfer(entry, action, local, String(args.remote));
  }

  if (action === "status") {
    const tools = deps();
    return `ssh ${tools.ssh ? "yes" : "no"} · scp ${tools.scp ? "yes" : "no"} · sshpass ${tools.sshpass ? "yes" : "no"}`;
  }

  return "unknown vps action. use add, list, remove, run, put, get or status.";
}

module.exports = { vps, dir };
