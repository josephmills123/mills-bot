"use strict";

// The WhatsApp side. Pairing is by phone number, not QR: you give the bot a number, it asks WhatsApp for a pairing code, and that code goes to you over Telegram. You type it into WhatsApp under Linked Devices -> Link with phone number.


const fs = require("fs");
const path = require("path");

const baileys = require("@whiskeysockets/baileys");
const pino = require("pino");

const makeWASocket = baileys.default || baileys;
const {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  Browsers,
} = baileys;

// A real browser fingerprint. WhatsApp links a device to the client it claims

// to be, and an invented one ("Mills", "1.0.0") is what gets a pairing refused.


// It is also what keeps two bots apart when they share one phone number. Each

// pairing registers as a *separate linked device*, and a different browser is

// what makes that registration distinct. Azula pairs as Windows/Chrome; this

// one pairs as Ubuntu/Firefox, so WhatsApp sees two devices rather than the

// same device trying to link twice — which is what was logging vex out.

const BROWSER_FINGERPRINT =
  Browsers && typeof Browsers.ubuntu === "function"
    ? Browsers.ubuntu("Firefox")
    : ["Ubuntu", "Firefox", "22.04.4"];

const config = require("./config");

const LOGGER = pino({ level: "silent" });

// The phone-number form of a sender, when one is available. A LID (`92273631068315@lid`) is not a phone number and cannot be compared to one. WhatsApp sends the real number in a parallel field on most messages, so that is preferred; otherwise the original value is returned unchanged.

function phoneForm(alt, fallback) {
  const candidate = String(alt || "").trim();
  if (candidate && !candidate.endsWith("@lid")) return candidate;
  const original = String(fallback || "").trim();
  if (original && !original.endsWith("@lid")) return original;
  return original || candidate;
}

class WhatsApp {
  // @param {object} opts @param {string} opts.authDir where the session credentials live @param {(code: string, phone: string) => void} opts.onPairingCode @param {(info: object) => void} opts.onOpen @param {(reason: string) => void} opts.onClose @param {(msg: object) => void} opts.onMessage

  constructor(opts) {
    this.authDir = opts.authDir || path.join(config.ROOT, "auth");
    this.onPairingCode = opts.onPairingCode || (() => {});
    this.onOpen = opts.onOpen || (() => {});
    this.onClose = opts.onClose || (() => {});
    this.onMessage = opts.onMessage || (() => {});

    this.sock = null;
    this.pairingPhone = null;
    this.pairingRequested = false;
    this.me = null;
    this.connected = false;
  }

  // This bot links exactly one WhatsApp number. Baileys writes one credential set per auth dir. Two numbers would mean two sockets in one process, and WhatsApp treats that as the same device trying to link twice — the second link kills the first. So a second number is refused outright rather than half-working.

  assertSingleAccount() {
    const existing = fs.existsSync(this.authDir)
      ? fs.readdirSync(this.authDir).filter((name) => name.endsWith(".json"))
      : [];
    if (!existing.length) return true;

    const credFile = path.join(this.authDir, "creds.json");
    if (!fs.existsSync(credFile)) return true;

    let creds = {};
    try {
      creds = JSON.parse(fs.readFileSync(credFile, "utf8"));
    } catch (err) {
      return true; // unreadable: treated as no pairing, gets cleared later

    }

    const linked = creds && creds.me && creds.me.id ? String(creds.me.id).split("@")[0] : null;
    if (creds.registered && linked && this.pairingPhone && linked !== this.pairingPhone) {
      throw new Error(
        `this bot is already linked to ${linked}. unlink it before pairing ${this.pairingPhone}`
      );
    }
    return true;
  }

  async start(opts = {}) {
    fs.mkdirSync(this.authDir, { recursive: true });

    // a restart must not leave the previous socket connected, or WhatsApp sees

    // two devices for one number and drops both.

    if (this.sock) {
      try {
        this.sock.ev.removeAllListeners();
        this.sock.end(undefined);
      } catch (err) {
        // already gone

      }
      this.sock = null;
    }

    // A half-finished pairing leaves unregistered creds on disk with `me` still

    // set. Baileys reads that as "this device is known but not linked" and

    // refuses to hand out a new code, so every retry fails the same way. When

    // the operator explicitly asks to pair again, those stale creds go first.

    if (opts.freshPair) {
      this.clearStalePairing();
    }

    const { state, saveCreds } = await useMultiFileAuthState(this.authDir);

    let version = [2, 3000, 0];
    try {
      const latest = await fetchLatestBaileysVersion();
      if (latest && latest.version) version = latest.version;
    } catch (err) {
      // This used to be swallowed completely, which meant a stale fallback
      // protocol version — a real cause of pairing silently not working —
      // left no trace anywhere. Say so, so it's visible in the run log.
      console.log(
        "[wa] could not fetch latest WhatsApp protocol version (" + err.message + "); " +
        "using bundled fallback " + JSON.stringify(version) + ". If pairing isn't working, " +
        "this may be why — an outdated version can be rejected by WhatsApp without a clear error."
      );
    }

    this.sock = makeWASocket({
      version,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, LOGGER),
      },
      logger: LOGGER,
      printQRInTerminal: false,
      browser: BROWSER_FINGERPRINT,
      syncFullHistory: false,
      // WhatsApp delivers messages reliably only to a device that presents as

      // online. Azula runs with this on and stays connected.

      markOnlineOnConnect: true,
      generateHighQualityLinkPreview: false,
      connectTimeoutMs: 60000,
      keepAliveIntervalMs: 30000,
    });

    this.sock.ev.on("creds.update", saveCreds);
    this.sock.ev.on("connection.update", (update) => this.handleConnection(update));
    this.sock.ev.on("messages.upsert", (payload) => this.handleMessages(payload));

    return this;
  }

  // Delete credentials left behind by a pairing that never completed. A registered session is never touched: that is a working link. Only the half-finished kind is removed, which is the state that blocks a new code.

  clearStalePairing() {
    const credFile = path.join(this.authDir, "creds.json");
    if (!fs.existsSync(credFile)) return false;
    try {
      const creds = JSON.parse(fs.readFileSync(credFile, "utf8"));
      if (creds && creds.registered) return false;
    } catch (err) {
      // an unreadable creds file is worse than none: it can never register

    }
    fs.rmSync(this.authDir, { recursive: true, force: true });
    fs.mkdirSync(this.authDir, { recursive: true });
    return true;
  }

  // Wipe the auth dir after WhatsApp revokes this device. Different from clearStalePairing: a revoked session is still marked `registered: true` on disk, so the unregistered check will not touch it — yet it can never connect again and it blocks a new pairing. This is the only case where a registered session is deleted, and only because WhatsApp has already declared it dead.

  wipeRevoked() {
    fs.rmSync(this.authDir, { recursive: true, force: true });
    fs.mkdirSync(this.authDir, { recursive: true });
    return true;
  }

  // Is there a finished pairing on disk?

  isPaired() {
    const credFile = path.join(this.authDir, "creds.json");
    if (!fs.existsSync(credFile)) return false;
    try {
      const creds = JSON.parse(fs.readFileSync(credFile, "utf8"));
      return Boolean(creds && creds.registered);
    } catch (err) {
      return false;
    }
  }

  // Ask WhatsApp for a pairing code. Phone must be full international digits.

  async requestPairing(phone) {
    const digits = String(phone || "").replace(/[^\d]/g, "");
    if (!digits || digits.length < 8) {
      throw new Error("that does not look like a phone number. give it with the country code, digits only");
    }
    if (!this.sock) throw new Error("not started yet");
    if (this.connected) throw new Error("already paired and connected");

    // one number at a time. two concurrent pairing requests confuse WhatsApp

    // and both codes end up dead, so a second number waits its turn.

    if (this.pairingRequested && this.pairingPhone && this.pairingPhone !== digits) {
      throw new Error(
        `already pairing ${this.pairingPhone}. finish that one, or disconnect it first`
      );
    }

    this.pairingPhone = digits;
    this.assertSingleAccount();
    this.pairingRequested = true;

    // Baileys has to finish its handshake before it will accept a code request.

    // Asking immediately is what produced silent failures; Azula waits three

    // seconds and pairs reliably.

    await new Promise((resolve) => setTimeout(resolve, 3000));

    const code = await this.sock.requestPairingCode(digits);
    return { code, phone: digits };
  }

  handleConnection(update) {
    const { connection, lastDisconnect, qr } = update || {};

    if (qr && !this.pairingRequested) {
      // a QR arrived and nobody asked for a code. Only nag once per 6h so the

      // reconnect loop does not spam the operator every minute.

      const now = Date.now();
      if (!this._lastQrNotify || now - this._lastQrNotify > 6 * 3600000) {
        this._lastQrNotify = now;
        this.onClose("needs_pairing");
      }
    }

    if (connection === "open") {
      this.connected = true;
      this.me = this.sock.user || null;
      this.pairingRequested = false;
      this.reconnectAttempts = 0;
      this.onOpen({ id: this.me && this.me.id, name: this.me && this.me.name });
      return;
    }

    if (connection === "close") {
      this.connected = false;
      const status =
        lastDisconnect &&
        lastDisconnect.error &&
        lastDisconnect.error.output &&
        lastDisconnect.error.output.statusCode;

      if (status === DisconnectReason.loggedOut) {
        this.onClose("logged_out");
        return;
      }

      this.onClose(`closed:${status || "unknown"}`);

      // everything else is transient. reconnect with a little backoff so a

      // dropped tunnel or a phone going offline does not end the session.

      if (!this.stopping) {
        this.reconnectAttempts = (this.reconnectAttempts || 0) + 1;
        const wait = Math.min(30000, 2000 * this.reconnectAttempts);
        console.log(`[wa] reconnecting in ${Math.round(wait / 1000)}s (attempt ${this.reconnectAttempts})`);
        setTimeout(() => {
          if (this.stopping) return;
          this.start().catch((err) => {
            console.error("[wa] reconnect failed:", err.message);
          });
        }, wait);
      }
    }
  }

  handleMessages(payload) {
    const { messages, type } = payload || {};
    if (type !== "notify") return;

    for (const raw of messages || []) {
      try {
        const parsed = this.readMessage(raw);
        if (parsed) this.onMessage(parsed);
      } catch (err) {
        console.error("[wa] could not read a message:", err.message);
      }
    }
  }

  // Normalise one Baileys message into something the bot can act on.

  readMessage(raw) {
    if (!raw || !raw.message) return null;
    if (raw.key && raw.key.fromMe) return null;

    const jid = raw.key && raw.key.remoteJid;
    if (!jid) return null;
    if (jid === "status@broadcast") return null;

    const msg = raw.message;
    const inner =
      msg.ephemeralMessage?.message ||
      msg.viewOnceMessage?.message ||
      msg.viewOnceMessageV2?.message ||
      msg.documentWithCaptionMessage?.message ||
      msg;

    const text =
      inner.conversation ||
      inner.extendedTextMessage?.text ||
      inner.imageMessage?.caption ||
      inner.videoMessage?.caption ||
      inner.documentMessage?.caption ||
      "";

    const mentioned = (inner.extendedTextMessage?.contextInfo?.mentionedJid || []).map(String);
    const quotedParticipant =
      inner.extendedTextMessage?.contextInfo?.participant ||
      inner.imageMessage?.contextInfo?.participant ||
      inner.videoMessage?.contextInfo?.participant ||
      null;

    const media =
      inner.imageMessage
        ? { kind: "image", mimetype: inner.imageMessage.mimetype }
        : inner.videoMessage
        ? { kind: "video", mimetype: inner.videoMessage.mimetype }
        : inner.audioMessage
        ? { kind: "audio", mimetype: inner.audioMessage.mimetype }
        : inner.documentMessage
        ? { kind: "document", mimetype: inner.documentMessage.mimetype, name: inner.documentMessage.fileName }
        : inner.stickerMessage
        ? { kind: "sticker", mimetype: inner.stickerMessage.mimetype }
        : null;

    const isGroup = jid.endsWith("@g.us");

    // Who sent it. In a group this is the participant, not the chat, and

    // Baileys 7 does not always put it on key.participant — for LID-addressed

    // groups it can arrive as a top-level field or as participantAlt. Reading

    // only key.participant made the sender undefined, which the allowlist then

    // treated as "not approved" and every group message was dropped.

    const participant =
      (raw.key && raw.key.participant) ||
      raw.participant ||
      raw.participantPn ||
      (raw.key && raw.key.participantAlt) ||
      null;

    const sender = isGroup ? participant || jid : jid;

    // WhatsApp increasingly addresses people by LID (an opaque per-account id

    // like 92273631068315@lid) instead of their phone number. An allowlist of

    // numbers can never match a LID, so the phone-number form is carried

    // alongside it: `participantAlt` in a group, `remoteJidAlt` in a DM.

    const senderPhone = phoneForm(
      isGroup
        ? (raw.key && raw.key.participantAlt) || raw.participantPn || participant
        : raw.key && raw.key.remoteJidAlt,
      sender
    );
    const chatPhone = phoneForm(raw.key.remoteJidAlt, jid);

    return {
      id: raw.key.id,
      chatId: jid,
      sender,
      senderPhone,
      chatPhone,
      isGroup,
      text: String(text || "").trim(),
      mentioned,
      quotedParticipant,
      media,
      pushName: raw.pushName || null,
      raw,
    };
  }

  // Should the bot answer this? DMs always. Groups only when it was mentioned or someone replied to one of its messages.

  shouldAnswer(message, allowed = null) {
    if (!message) return false;

    // ── who is speaking ──────────────────────────────────────────────────────

    
    // A private bot answers its list and nobody else. In a group the *sender*

    // is what must be on the list — the group itself never has to be added.

    // That is deliberate: adding a group would mean every member of it gets

    // answered, which is the opposite of what a private bot is for.

    
    // Every identity the message carries is tried, because WhatsApp may address

    // the sender by LID rather than phone number, and a LID can never match a

    // list of numbers.

    if (allowed) {
      const identities = message.isGroup
        ? [message.senderPhone, message.sender]
        : [message.senderPhone, message.sender, message.chatPhone, message.chatId];

      const present = identities.filter(Boolean);
      if (!present.some((id) => allowed.has(id))) return false;
    }

    // a DM from an approved number is answered outright

    if (!message.isGroup) return true;

    // ── did they actually address me ─────────────────────────────────────────

    
    // Three ways, and all three count: a tag, a reply to one of my messages, or

    // calling me by name in the text. Being on the allowlist is not permission

    // to answer every message in a group.

    const mine = this.selfIdentities();

    const isMine = (jid) => {
      const digits = String(jid || "").split("@")[0].split(":")[0].replace(/\D/g, "");
      if (!digits) return false;
      return mine.some((own) => own === digits || own.slice(-10) === digits.slice(-10));
    };

    // 1. tagged

    if ((message.mentioned || []).some(isMine)) return true;

    // 2. replied to one of my messages

    if (message.quotedParticipant && isMine(message.quotedParticipant)) return true;

    // 3. called by name

    if (this.calledByName(message.text)) return true;

    return false;
  }

  // Is the bot being called by name in the text? Matched on a word boundary so "vex" counts but "vexing" and "convex" do not, and case is ignored. The names come from BOT_NAMES in the env, with sane defaults, so an operator can rename without touching code.

  calledByName(text) {
    const body = String(text || "").toLowerCase();
    if (!body) return false;

    const names = String(process.env.BOT_NAMES || "mills,favour,both")
      .split(",")
      .map((n) => n.trim().toLowerCase())
      .filter(Boolean);

    return names.some((name) => {
      if (name === "both") return /^\s*@?both(?:\s*[:,]|\s+of\s+you\b)/i.test(body);
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(body);
    });
  }

  // Every form of this account's own identity: phone jid and LID.

  selfIdentities() {
    const out = new Set();
    const add = (value) => {
      const digits = String(value || "").split("@")[0].split(":")[0].replace(/\D/g, "");
      if (digits) out.add(digits);
    };
    add(this.selfJid());
    const user = (this.sock && this.sock.user) || this.me || {};
    add(user.id);
    add(user.lid);
    add(user.phoneNumber);
    return [...out];
  }

  selfJid() {
    const id = this.me && this.me.id;
    if (!id) return "";
    return String(id).split("@")[0].split(":")[0];
  }

  async sendText(chatId, text) {
    if (!this.sock) throw new Error("not connected");
    return this.sock.sendMessage(chatId, { text: String(text) });
  }

  async sendImage(chatId, buffer, caption = "") {
    if (!this.sock) throw new Error("not connected");
    return this.sock.sendMessage(chatId, { image: buffer, caption });
  }

  async sendDocument(chatId, buffer, filename, mimetype = "application/octet-stream") {
    if (!this.sock) throw new Error("not connected");
    return this.sock.sendMessage(chatId, {
      document: buffer,
      fileName: filename,
      mimetype,
    });
  }

  // Download the media attached to a message into a file.

  async downloadMedia(message, targetPath) {
    const { downloadMediaMessage } = baileys;
    const buffer = await downloadMediaMessage(
      message.raw,
      "buffer",
      {},
      { logger: LOGGER, reuploadRequest: this.sock.updateMediaMessage }
    );
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, buffer);
    return targetPath;
  }

  // Show "typing…" in a chat. Two details make this work and both are easy to miss: - In a DM, `presenceSubscribe` must be called first or WhatsApp ignores the update entirely. A group needs no subscribe. - Baileys 7 silently drops the call if the socket has no user id yet, so this returns quietly rather than pretending it worked. Returns true only when the presence was actually sent.

  async typing(jid) {
    if (!this.sock || !this.connected) return false;
    if (!this.sock.user || !this.sock.user.id) return false;

    try {
      if (!String(jid || "").endsWith("@g.us") && typeof this.sock.presenceSubscribe === "function") {
        await this.sock.presenceSubscribe(jid);
      }
      await this.sock.sendPresenceUpdate("composing", jid);
      return true;
    } catch (err) {
      console.warn("[wa] typing indicator failed:", err.message);
      return false;
    }
  }

  // Clear the typing indicator. Called once the reply is actually sent.

  async stopTyping(jid) {
    if (!this.sock || !this.sock.user || !this.sock.user.id) return false;
    try {
      await this.sock.sendPresenceUpdate("paused", jid);
      return true;
    } catch (err) {
      return false;
    }
  }

  async logout() {
    this.stopping = true;
    if (this.sock) {
      try {
        await this.sock.logout();
      } catch {
        // already gone

      }
    }
    this.connected = false;
    fs.rmSync(this.authDir, { recursive: true, force: true });
  }

  async close() {
    this.stopping = true;
    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch {
        // already closed

      }
    }
  }
}

module.exports = { WhatsApp };
