"use strict";

// Durable memory: notes that survive a wipe, and can be searched rather than re-read in full. Why entries and not one blob ---------------------------- A single markdown file works until it does not. It gets long, so loading it costs tokens on every turn; it cannot be edited, so a stale fact sits next to a corrected one and the model believes whichever it reads first; and it cannot be searched, so "what did I say about the deploy" means reading all of it. So memory is a list of entries, each with an id, a kind, a timestamp, and one fact. That gives three things a blob cannot: search find the two lines that matter instead of loading forty correct replace one entry without rewriting the rest forget remove one entry, and know it is gone The old single-file form is still read, because a bot that has been running has one and losing it would be worse than the awkwardness of reading both.


const fs = require("fs");
const path = require("path");

const config = require("./config");

const MAX_ENTRIES = 300;
const MAX_ENTRY_CHARS = 2000;

const KINDS = ["fact", "preference", "person", "project", "decision", "note"];

function folder(userId) {
  const dir = config.userDir(userId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function storeFile(userId) {
  return path.join(folder(userId), "memory.json");
}

// The old flat file, still honoured.

function legacyFile(userId) {
  return config.userMemory(userId);
}

function readStore(userId) {
  try {
    const raw = JSON.parse(fs.readFileSync(storeFile(userId), "utf8"));
    if (Array.isArray(raw)) return raw;
    if (raw && Array.isArray(raw.entries)) return raw.entries;
    return [];
  } catch {
    return [];
  }
}

function writeStore(userId, entries) {
  const target = storeFile(userId);
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(entries, null, 2), "utf8");
  fs.renameSync(tmp, target);
  try {
    fs.chmodSync(target, 0o600);
  } catch {
    // best effort

  }
  return entries;
}

function id() {
  return `m-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

function now() {
  return new Date().toISOString().replace("T", " ").slice(0, 16);
}

// Every entry, newest first, plus whatever the legacy file holds.

function all(userId) {
  const entries = readStore(userId);
  const legacy = read(userId);
  if (legacy) {
    entries.push({
      id: "legacy",
      kind: "note",
      text: legacy,
      created: "before entries",
      legacy: true,
    });
  }
  return entries.sort((a, b) => String(b.created || "").localeCompare(String(a.created || "")));
}

// The old flat read. Kept because the prompt and the quota code call it, and because a user who has been running for a month has a memory.md full of things worth keeping. It returns the legacy text only — the entries are read through `all`.

function read(userId) {
  const target = legacyFile(userId);
  try {
    if (!fs.existsSync(target)) return "";
    return fs.readFileSync(target, "utf8").trim();
  } catch {
    return "";
  }
}

// Add one entry. This is the main write path.

function add(userId, text, kind = "note") {
  const body = String(text || "").trim();
  if (!body) return { ok: false, error: "nothing to remember" };

  const entries = readStore(userId);
  if (entries.length >= MAX_ENTRIES) {
    // drop the oldest rather than refuse: a full memory that stops accepting

    // new facts is worse than one that forgets its oldest

    entries.sort((a, b) => String(a.created || "").localeCompare(String(b.created || "")));
    entries.shift();
  }

  // a near-duplicate is noise, not a new fact

  const lower = body.toLowerCase();
  const duplicate = entries.find((entry) => String(entry.text || "").toLowerCase() === lower);
  if (duplicate) {
    return { ok: true, id: duplicate.id, duplicate: true, note: "already remembered" };
  }

  const entry = {
    id: id(),
    kind: KINDS.includes(String(kind).toLowerCase()) ? String(kind).toLowerCase() : "note",
    text: body.slice(0, MAX_ENTRY_CHARS),
    created: now(),
  };
  entries.push(entry);
  writeStore(userId, entries);
  return { ok: true, id: entry.id, entry };
}

// Remove one entry by id.

function remove(userId, entryId) {
  const entries = readStore(userId);
  const before = entries.length;
  const kept = entries.filter((entry) => entry.id !== entryId);
  if (kept.length === before) {
    // the legacy blob has no ids, so "forget everything old" is by name

    if (entryId === "legacy" || entryId === "all") {
      try {
        fs.unlinkSync(legacyFile(userId));
      } catch {
        // already gone

      }
      return { ok: true, removed: before };
    }
    return { ok: false, error: `no entry with id ${entryId}` };
  }
  writeStore(userId, kept);
  return { ok: true, removed: 1 };
}

// Search. Deliberately simple: every word in the query has to appear somewhere in the entry, case-insensitive, and entries are scored by how many matched. A vector index would be better and would also be a dependency and an embedding call on every write; for a few hundred short notes, matching words is enough and it never fails.

function search(userId, query, limit = 10) {
  const words = String(query || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2);

  const entries = all(userId);
  if (!words.length) return entries.slice(0, limit);

  const scored = [];
  for (const entry of entries) {
    const haystack = `${entry.kind || ""} ${entry.text || ""}`.toLowerCase();
    let score = 0;
    for (const word of words) {
      if (haystack.includes(word)) score += 1;
    }
    if (score) scored.push({ entry, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((row) => row.entry);
}

// A short inventory, for "what do you remember".

function list(userId, limit = 50) {
  const entries = all(userId);
  return {
    count: entries.length,
    entries: entries.slice(0, limit).map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      created: entry.created,
      text: String(entry.text || "").slice(0, 300),
    })),
  };
}

// ------------------------------------------------------------------- legacy api


// Replace the whole legacy blob. Kept for compatibility.

function write(userId, text) {
  const target = legacyFile(userId);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${String(text || "").trim()}\n`, "utf8");
  return target;
}

// Append to the legacy blob. Deliberately still writes the flat file rather than an entry: `append` is the old call, and something that used it before expects `read` to return what it wrote. The entry store is what `add` writes, and `all()` reads both.

function append(userId, text) {
  const addition = String(text || "").trim();
  if (!addition) return false;
  const current = read(userId);
  write(userId, current ? `${current}\n\n${addition}` : `# memory\n\n${addition}`);
  return true;
}

function clear(userId) {
  let cleared = false;
  try {
    fs.unlinkSync(legacyFile(userId));
    cleared = true;
  } catch {
    cleared = false;
  }
  try {
    fs.unlinkSync(storeFile(userId));
    cleared = true;
  } catch {
    // nothing there

  }
  return cleared;
}

// When memory was last written — the newer of the two files.

function stamp(userId) {
  let newest = null;
  for (const target of [legacyFile(userId), storeFile(userId)]) {
    try {
      const when = fs.statSync(target).mtime;
      if (!newest || when > newest) newest = when;
    } catch {
      // not there

    }
  }
  return newest ? newest.toISOString().replace("T", " ").slice(0, 16) : null;
}

function size(userId) {
  let total = 0;
  for (const target of [legacyFile(userId), storeFile(userId)]) {
    try {
      total += fs.statSync(target).size;
    } catch {
      // not there

    }
  }
  return total;
}

// One line for the prompt: does this person have notes worth reading?

function has(userId) {
  return all(userId).length > 0;
}

module.exports = {
  file: legacyFile,
  read,
  write,
  append,
  add,
  remove,
  search,
  list,
  all,
  clear,
  stamp,
  size,
  has,
  KINDS,
  MAX_ENTRIES,
};
