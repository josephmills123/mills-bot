"use strict";

// Token budget per user, rolling window. The web endpoint does not hand back a token count, so this estimates from characters. Four characters per token is close enough for a budget. The window is a rolling hour, not a fixed clock hour, so nobody can burst twice in a row at the top of the hour.


const fs = require("fs");
const path = require("path");

const config = require("./config");

const CHARS_PER_TOKEN = 4;
const WINDOW_SECONDS = 3600;

function file(userId) {
  return path.join(config.userDir(userId), "usage.json");
}

function load(userId) {
  try {
    const filePath = file(userId);
    if (!fs.existsSync(filePath)) return [];
    const rows = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

function save(userId, rows) {
  fs.writeFileSync(file(userId), JSON.stringify(rows.slice(-4000)), "utf8");
}

function prune(rows, now = Date.now() / 1000) {
  const cutoff = now - WINDOW_SECONDS;
  return rows.filter((row) => (row.t || 0) > cutoff);
}

function estimate(chars) {
  const count = typeof chars === "string" ? chars.length : Number(chars) || 0;
  if (!count || count < 0) return 0;
  return Math.max(1, Math.floor(count / CHARS_PER_TOKEN));
}

// no single exchange may count for more than this, whatever was actually sent.

// one pasted book or one very long tool transcript would otherwise cost a

// person their whole hourly budget in a single message.

const MAX_PER_EXCHANGE = 12000;

function record(userId, promptChars, replyChars) {
  const tokens = Math.min(
    estimate(promptChars) + estimate(replyChars),
    MAX_PER_EXCHANGE
  );
  const rows = prune(load(userId));
  rows.push({ t: Date.now() / 1000, tok: tokens });
  save(userId, rows);
  return tokens;
}

function used(userId) {
  return prune(load(userId)).reduce((sum, row) => sum + (row.tok || 0), 0);
}

// Admins have no cap. Everyone else gets the configured hourly budget.

function limit(userId = null) {
  if (userId !== null && userId !== undefined && config.isAdmin(userId)) return 0;
  return config.envInt("HOURLY_TOKEN_LIMIT", config.DEFAULT_HOURLY_TOKENS);
}

// null means unlimited, 0 means spent.

function remaining(userId) {
  const cap = limit(userId);
  if (cap <= 0) return null;
  return Math.max(0, cap - used(userId));
}

// How long until it resets, in words. Never a clock time: "back at 22:17" is wrong the moment their clock differs, and it reads like a machine talking.

function untilReset(userId) {
  const left = Math.max(0, Math.round(resetIn(userId)));
  if (left < 60) return "in a moment";
  const minutes = Math.floor(left / 60);
  if (minutes < 60) return minutes === 1 ? "in 1 minute" : `in ${minutes} minutes`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const unit = hours === 1 ? "hour" : "hours";
  if (rest < 5) return `in ${hours} ${unit}`;
  return `in ${hours} ${unit} ${rest} minutes`;
}

function resetIn(userId) {
  const rows = prune(load(userId));
  if (!rows.length) return 0;
  const oldest = Math.min(...rows.map((row) => row.t || 0));
  return Math.max(0, Math.ceil(oldest + WINDOW_SECONDS - Date.now() / 1000));
}

function blocked(userId) {
  const left = remaining(userId);
  return left !== null && left <= 0;
}

function clear(userId) {
  try {
    fs.unlinkSync(file(userId));
  } catch {
    // already gone

  }
}

module.exports = {
  CHARS_PER_TOKEN,
  WINDOW_SECONDS,
  estimate,
  record,
  used,
  limit,
  remaining,
  resetIn,
  untilReset,
  MAX_PER_EXCHANGE,
  blocked,
  clear,
};
