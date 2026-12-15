"use strict";

const fs = require("fs");
const path = require("path");
const config = require("./config");

function identity(userId) {
  return String(userId || "").replace(/:tg:(?:mills|favour)$/i, "");
}

function safeId(value) {
  const id = String(value || "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100);
  if (!id) throw new Error("team collaboration needs a task id");
  return id;
}

function location(userId, collabId) {
  const base = identity(userId);
  if (!base) throw new Error("team collaboration needs an operator identity");
  const dir = path.join(config.userDir(base), "team", safeId(collabId));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function self(userId) {
  return /:tg:favour$/i.test(String(userId)) ? "favour" : "mills";
}

async function run(userId, args = {}) {
  const action = String(args.action || "read").toLowerCase();
  const collabId = args.collab_id || args.task_id;
  const dir = location(userId, collabId);
  const file = path.join(dir, "messages.jsonl");
  const me = self(userId);

  if (action === "send") {
    const message = String(args.message || args.text || "").trim();
    if (!message) return "error: provide a message for your teammate";
    const to = String(args.to || "both").toLowerCase();
    if (!["mills", "favour", "both"].includes(to)) return "error: recipient must be mills, favour, or both";
    const record = { id: Date.now() + "-" + Math.random().toString(36).slice(2, 8), from: me, to, message: message.slice(0, 6000), created_at: new Date().toISOString() };
    fs.appendFileSync(file, JSON.stringify(record) + "\n", "utf8");
    return "Successfully sent a collaboration note to " + to + ".";
  }

  if (action === "read" || action === "inbox") {
    if (!fs.existsSync(file)) return "No teammate messages yet.";
    const records = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).slice(-80).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
    const incoming = records.filter((item) => item.from !== me && (item.to === me || item.to === "both"));
    if (!incoming.length) return "No teammate messages yet.";
    return JSON.stringify(incoming.slice(-30), null, 2);
  }

  if (action === "status") {
    if (!fs.existsSync(file)) return JSON.stringify({ task_id: safeId(collabId), messages: 0 });
    const count = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).length;
    return JSON.stringify({ task_id: safeId(collabId), messages: count, role: me });
  }

  return "error: use team actions send, read, or status";
}

module.exports = { run };
