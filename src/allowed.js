"use strict";

// Who this bot is allowed to answer. Mills node is a private bot. It answers only the WhatsApp numbers the operator has added, and nobody else — not in a DM, not in a group, not when mentioned. The list lives on disk so it survives a restart, and it starts empty: an unconfigured bot answers nobody rather than everybody. Numbers are compared as digits only, so +234 801 234 5678, 2348012345678 and 234-801-234-5678 are the same person.


const fs = require("fs");
const path = require("path");

const config = require("./config");

// Digits only, so every way of writing a number compares equal.

function digits(value) {
  return String(value || "").replace(/[^\d]/g, "");
}

// WhatsApp jids carry a device suffix and a server part: 2348012345678:3@s.whatsapp.net

function fromJid(jid) {
  return digits(String(jid || "").split("@")[0].split(":")[0]);
}

class Allowed {
  constructor(file) {
    this.file = file || path.join(config.DATA_DIR, "allowed.json");
    this.cache = null;
  }

  _load() {
    if (this.cache) return this.cache;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.numbers) ? raw.numbers : [];
      this.cache = new Set(list.map(digits).filter(Boolean));
    } catch (err) {
      // no file, or a broken one, means nobody is allowed. failing closed is

      // the only safe direction for a whitelist.

      this.cache = new Set();
    }
    return this.cache;
  }

  _save(set) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify([...set].sort(), null, 2), "utf8");
    try {
      fs.chmodSync(this.file, 0o600);
    } catch (err) {
      // best effort

    }
    this.cache = set;
  }

  // Every number on the list, digits only.

  list() {
    return [...this._load()].sort();
  }

  // Is this number allowed? Accepts a bare number or a full jid.

  has(value) {
    // a jid carries a device suffix and a server part. stripping non-digits

    // from the whole string would fold "…:3@s.whatsapp.net" into the number

    // and never match, so the jid shape is handled first.

    const raw = String(value || "");
    // for a LID the local part IS the identity, so its digits are kept whole.

    // for a phone jid the device suffix must be dropped first.

    const number = raw.includes("@") ? fromJid(raw) : digits(raw);
    if (!number) return false;
    const set = this._load();
    if (set.has(number)) return true;
    // a jid may carry a device suffix that digits() already stripped, but a

    // caller may also pass a number with a leading zero or a country code

    // spelled differently. compare the last 10 digits as a fallback so a

    // number saved one way still matches a message arriving another way.

    const tail = number.slice(-10);
    for (const saved of set) {
      if (saved.slice(-10) === tail) return true;
    }
    return false;
  }

  add(value) {
    const number = digits(value);
    if (!number || number.length < 8) {
      throw new Error("that is not a phone number. give it with the country code, digits only");
    }
    const set = new Set(this._load());
    if (set.has(number)) return { added: false, number };
    set.add(number);
    this._save(set);
    return { added: true, number };
  }

  remove(value) {
    const number = digits(value);
    const set = new Set(this._load());
    if (set.delete(number)) {
      this._save(set);
      return true;
    }
    // fall back to the tail match so a number saved with a country code can be

    // removed by its local form

    const tail = number.slice(-10);
    for (const saved of [...set]) {
      if (saved.slice(-10) === tail) {
        set.delete(saved);
        this._save(set);
        return true;
      }
    }
    return false;
  }

  clear() {
    const count = this._load().size;
    this._save(new Set());
    return count;
  }
}

module.exports = { Allowed, digits, fromJid };
