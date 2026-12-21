"use strict";

// Which model the bot is talking to, switchable at runtime.
//
// The model used to be fixed at boot: DEEPSEEK_MODEL was read once, handed to
// the client, and changing it meant editing .env and restarting. Now the
// choice is a small piece of state: a list of allowed models from the
// environment, and the active one saved to disk so a restart keeps it.
//
// MILLS_MODELS="deepseek-chat,deepseek-reasoner" replaces the default list.

const fs = require("fs");
const path = require("path");
const config = require("./config");

const DEFAULT_MODELS = ["deepseek-chat", "deepseek-reasoner"];

function available() {
  const raw = config.env("MILLS_MODELS");
  const list = (raw ? raw.split(",") : DEFAULT_MODELS)
    .map((name) => name.trim())
    .filter(Boolean);
  return [...new Set(list)];
}

function file() {
  return path.join(config.DATA_DIR, "active-model.json");
}

// The saved choice, but only if it is still allowed. Falls back to the model
// the credentials named, then to the first allowed one.
function current(fallback = "deepseek-chat") {
  const allowed = available();
  try {
    const saved = JSON.parse(fs.readFileSync(file(), "utf8"));
    if (saved && allowed.includes(saved.model)) return saved.model;
  } catch {
    // nothing saved yet
  }
  return allowed.includes(fallback) ? fallback : allowed[0] || fallback;
}

function set(model) {
  const value = String(model || "").trim();
  const allowed = available();
  if (!allowed.includes(value)) {
    throw new Error(`unknown model "${value}". available: ${allowed.join(", ")}`);
  }
  fs.mkdirSync(config.DATA_DIR, { recursive: true });
  fs.writeFileSync(
    file(),
    JSON.stringify({ model: value, updated_at: new Date().toISOString() }, null, 2) + "\n"
  );
  return value;
}

module.exports = { available, current, set };
