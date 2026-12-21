"use strict";

// Per-user chat state: the live session, the parent id, and the transcript.


const fs = require("fs");
const path = require("path");

const config = require("./config");

function blank() {
  return {
    session_id: null,
    parent_message_id: null,
    sent_system: false,
    needs_replay: false,
    history: [],
    active_session: null,
    created_at: Date.now() / 1000,
  };
}

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

function load(userId) {
  const state = readJson(config.userState(userId), null);
  if (!state) return blank();
  return { ...blank(), ...state, history: state.history || [] };
}

function save(userId, state) {
  trim(state, config.historyKeep(userId));
  writeJson(config.userState(userId), state);
  return state;
}

function trim(state, keep) {
  const history = state.history || [];
  if (!keep || history.length <= keep) return state;
  // never cut in the middle of a tool exchange: keep the tail

  state.history = history.slice(history.length - keep);
  return state;
}

function ensureSession(userId) {
  const state = load(userId);
  if (!state.session_id) state.session_id = null;
  if (state.needs_replay === undefined) state.needs_replay = false;
  return state;
}

function resetUser(userId) {
  for (const file of [config.userState(userId), config.userSessions(userId)]) {
    try {
      fs.unlinkSync(file);
    } catch {
      // already gone

    }
  }
  for (const dir of [config.userInbox(userId), config.userOutbox(userId)]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // already gone

    }
  }
}

// ---------------------------------------------------------------- the book

function loadBook(userId) {
  return readJson(config.userSessions(userId), {});
}

function saveBook(userId, book) {
  writeJson(config.userSessions(userId), book);
}

// Park the current chat under a name so it can be switched back to.

function remember(userId, state, name = null) {
  if (!state.session_id || !(state.history || []).length) return null;
  const book = loadBook(userId);
  const key = state.session_id;
  book[key] = {
    session_id: key,
    parent_message_id: state.parent_message_id || null,
    history: state.history,
    name: name || book[key]?.name || null,
    saved_at: Date.now() / 1000,
  };
  saveBook(userId, book);
  return key;
}

function sessionList(userId) {
  const book = loadBook(userId);
  return Object.values(book).sort((a, b) => (b.saved_at || 0) - (a.saved_at || 0));
}

function findSession(userId, token) {
  const rows = sessionList(userId);
  const needle = String(token || "").toLowerCase();
  return (
    rows.find((row) => row.session_id === token) ||
    rows.find((row) => (row.name || "").toLowerCase() === needle) ||
    rows.find((row) => row.session_id.toLowerCase().startsWith(needle)) ||
    null
  );
}

function switchTo(userId, row) {
  const state = load(userId);
  if (state.session_id && (state.history || []).length) {
    remember(userId, state);
  }
  state.session_id = row.session_id;
  state.parent_message_id = row.parent_message_id || null;
  state.history = row.history || [];
  state.sent_system = false;
  state.needs_replay = true;
  state.active_session = row.session_id;
  save(userId, state);
  return state;
}

function forget(userId, sessionId) {
  const book = loadBook(userId);
  if (!(sessionId in book)) return false;
  delete book[sessionId];
  saveBook(userId, book);
  return true;
}

module.exports = {
  blank,
  load,
  save,
  trim,
  ensureSession,
  resetUser,
  loadBook,
  saveBook,
  remember,
  sessionList,
  findSession,
  switchTo,
  forget,
};
