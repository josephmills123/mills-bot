"use strict";

// Who is allowed in, what they are using, and who a broadcast reaches.


const fs = require("fs");
const path = require("path");

const config = require("./config");

const REGISTRY = path.join(config.DATA_DIR, "users.json");

function load() {
  try {
    if (!fs.existsSync(REGISTRY)) return {};
    return JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
  } catch {
    return {};
  }
}

function save(book) {
  fs.mkdirSync(path.dirname(REGISTRY), { recursive: true });
  const tmp = `${REGISTRY}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(book, null, 2), "utf8");
  fs.renameSync(tmp, REGISTRY);
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function get(userId) {
  return load()[String(userId)] || null;
}

// Register on first sight, refresh the display name, roll the daily counter.

function touch(userId, username = null, firstName = null) {
  const book = load();
  const key = String(userId);
  const row = book[key] || {
    id: key,
    joined_at: Date.now() / 1000,
    messages: 0,
    day: today(),
  };

  if (row.day !== today()) {
    row.day = today();
    row.messages = 0;
  }

  row.last_seen = Date.now() / 1000;
  if (username) row.username = username;
  if (firstName) row.first_name = firstName;
  if (!row.joined_at) row.joined_at = Date.now() / 1000;

  book[key] = row;
  save(book);
  return row;
}

function bump(userId) {
  const book = load();
  const key = String(userId);
  const row = book[key];
  if (!row) return;
  if (row.day !== today()) {
    row.day = today();
    row.messages = 0;
  }
  row.messages = (row.messages || 0) + 1;
  row.last_seen = Date.now() / 1000;
  save(book);
}

function block(userId, value = true) {
  const book = load();
  const key = String(userId);
  if (!book[key]) return false;
  book[key].blocked = Boolean(value);
  save(book);
  return true;
}

// Allowlist when one is set, otherwise open to anyone.

function allowed(userId) {
  const key = String(userId);

  const row = get(key);
  if (row && row.blocked) return false;

  const raw = config.env("ALLOWED_USERS");
  if (!raw) return true;

  const listed = new Set(
    raw
      .replace(/,/g, " ")
      .split(/\s+/)
      .filter(Boolean)
  );
  if (listed.has("*")) return true;
  return listed.has(key);
}

// Everyone a broadcast should reach: registered, not blocked, oldest first.

function recipients() {
  const book = load();
  return Object.values(book)
    .filter((row) => !row.blocked && row.id)
    .sort((a, b) => (a.joined_at || 0) - (b.joined_at || 0))
    .map((row) => String(row.id));
}

// Recipients who have actually sent something recently.

function active(days = 7) {
  const cutoff = Date.now() / 1000 - days * 86400;
  return Object.values(load())
    .filter((row) => row.id && !row.blocked && (row.last_seen || 0) >= cutoff)
    .map((row) => String(row.id));
}

function overQuota(userId) {
  if (config.isAdmin(userId)) return false;
  const limit = config.envInt("DAILY_MESSAGE_LIMIT", config.DEFAULT_DAILY_MESSAGES);
  if (limit <= 0) return false;
  const row = get(userId) || {};
  if (row.day !== today()) return false;
  return Number(row.messages || 0) >= limit;
}

function quotaLine(userId) {
  const row = get(userId) || {};
  const count = row.day === today() ? Number(row.messages || 0) : 0;
  const limit = config.envInt("DAILY_MESSAGE_LIMIT", config.DEFAULT_DAILY_MESSAGES);
  if (config.isAdmin(userId)) return `${count} messages today, no limit`;
  if (limit <= 0) return `${count} messages today, no cap`;
  return `${count} of ${limit} messages today`;
}

module.exports = {
  REGISTRY,
  load,
  save,
  get,
  touch,
  bump,
  block,
  allowed,
  recipients,
  active,
  overQuota,
  quotaLine,
  today,
};
