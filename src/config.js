"use strict";

// Paths, environment, per-user layout. The Node twin of the Python config.


const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SRC_DIR = path.join(ROOT, "src");
const DATA_DIR = process.env.VEX_DATA_DIR
  ? path.resolve(process.env.VEX_DATA_DIR)
  : path.join(ROOT, "data");
const ENV_FILE = path.join(ROOT, ".env");
const SYSTEM_FILE = path.join(ROOT, "prompts", "system_prompt.txt");

// A long task needs room to finish. The old ceiling was cut to 30 rounds to
// protect the context window, but that traded a real failure (a half-done job)
// for a hypothetical one. Context growth is handled where it actually
// happens now: old tool results are pruned in the turn loop, so a long run
// stays cheap without being cut short.
const MAX_ROUNDS = 60;
const MAX_ROUNDS_ADMIN = 80;
// Fresh tool output is kept in full up to this many characters; older rounds
// are trimmed (see OLD_TOOL_RESULT_CAP in agent.js), which is what keeps the
// transcript from ballooning over a long turn.
const TOOL_RESULT_CAP = 8000;
const HISTORY_KEEP = 60;
const HISTORY_KEEP_ADMIN = 100000;
const TURN_TIMEOUT = 600;

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_SEND_BYTES = 45 * 1024 * 1024;

const DEFAULT_DAILY_MESSAGES = 200;
const DEFAULT_HOURLY_TOKENS = 40000;

// Read .env into process.env without clobbering what is already set.

function loadEnv(file = ENV_FILE) {
  if (!fs.existsSync(file)) return false;
  const text = fs.readFileSync(file, "utf8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return true;
}

function env(name, fallback = "") {
  const value = process.env[name];
  return value === undefined || value === null ? fallback : String(value).trim();
}

function envInt(name, fallback = 0) {
  const value = parseInt(env(name, String(fallback)), 10);
  return Number.isFinite(value) ? value : fallback;
}

function envBool(name, fallback = false) {
  const raw = env(name, "").toLowerCase();
  if (!raw) return fallback;
  return ["1", "true", "yes", "on"].includes(raw);
}

function isAdmin(userId) {
  const raw = env("ADMIN_ID");
  if (!raw) return false;
  const ids = raw.split(/[,\s]+/).filter(Boolean);
  if (ids.includes(String(userId))) return true;
  // MCP jobs use an isolated session namespace but inherit the authenticated operator's rights.
  if (String(userId).startsWith("mcp:") && ids.includes(String(userId).slice(4))) return true;
  return false;
}

function historyKeep(userId) {
  return isAdmin(userId) ? HISTORY_KEEP_ADMIN : HISTORY_KEEP;
}

function maxRounds(userId) {
  return isAdmin(userId) ? MAX_ROUNDS_ADMIN : MAX_ROUNDS;
}

// ------------------------------------------------------------------ layout

function userDir(userId) {
  const dir = path.join(DATA_DIR, "users", String(userId));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function userWorkspace(userId) {
  const dir = path.join(userDir(userId), "workspace");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function userState(userId) {
  return path.join(userDir(userId), "state.json");
}

// Durable notes. Deliberately outside the workspace and outside state.json, so neither a workspace wipe nor a session wipe can touch it.

function userMemory(userId) {
  return path.join(userDir(userId), "memory.md");
}

function userSessions(userId) {
  return path.join(userDir(userId), "sessions.json");
}

function userInbox(userId) {
  const dir = path.join(userDir(userId), "inbox");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function userOutbox(userId) {
  const dir = path.join(userDir(userId), "outbox");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

module.exports = {
  ROOT,
  SRC_DIR,
  DATA_DIR,
  ENV_FILE,
  SYSTEM_FILE,
  MAX_ROUNDS,
  MAX_ROUNDS_ADMIN,
  TOOL_RESULT_CAP,
  HISTORY_KEEP,
  HISTORY_KEEP_ADMIN,
  TURN_TIMEOUT,
  MAX_UPLOAD_BYTES,
  MAX_SEND_BYTES,
  DEFAULT_DAILY_MESSAGES,
  DEFAULT_HOURLY_TOKENS,
  loadEnv,
  env,
  envInt,
  envBool,
  isAdmin,
  historyKeep,
  maxRounds,
  userDir,
  userWorkspace,
  userState,
  userMemory,
  userSessions,
  userInbox,
  userOutbox,
};
