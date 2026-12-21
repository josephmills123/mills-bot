"use strict";

// The Telegram control panel. This class does NOT poll. Telegram permits exactly one getUpdates consumer per bot token, and src/telegram.js owns that long-poll. Two pollers race, one gets a 409 and dies, and commands routed through the dead one are lost. The single poller forwards admin slash-commands here via control.handle().


const fs = require("fs");
const path = require("path");
const os = require("os");
const config = require("./config");
const { postJson } = require("./http");

const API = "https://api.telegram.org";

const HELP = `*Mills · control panel*

*model*
/model            pick the active model (buttons)
/model <name>     switch directly

*link*
/pair <phone>     link a number, digits with country code
/code             show the pairing code again
/logout           unlink WhatsApp and wipe the session
/status           connection, uptime, message counts
/restart          restart the bot

*who it answers*
/addsudo <num>    allow a number, dms and groups
/rmsudo <num>     stop answering that number
/sudo             the list
/clearsudo        empty the list (answers nobody)

*groups*
/promote <id>     make someone a group admin (or reply to them)
/demote <id>      take it back

*people*
/users            everyone who has messaged
/stats            totals
/broadcast <msg>  announce to everyone
/block <id>       stop someone
/unblock <id>     let them back in
/wipe <id>        clear someone's chat state

/help             this`;

class Control {
  constructor(token, { onCommand, onCallback } = {}) {
    this.token = token;
    this.onCommand = onCommand || (() => {});
    this.onCallback = onCallback || (() => {});
    this.adminIds = config.env("ADMIN_ID").split(/[,\s]+/).filter(Boolean);
    this.adminId = this.adminIds[0] || null;
  }

  async call(method, payload = {}, timeoutMs = 60000) {
    const response = await postJson(`${API}/bot${this.token}/${method}`, payload, {
      timeout: timeoutMs,
    });
    let body;
    try {
      body = response.json();
    } catch {
      throw new Error(`telegram returned ${response.status} and not json`);
    }
    if (!body.ok) {
      throw new Error(body.description || `telegram ${response.status}`);
    }
    return body.result;
  }

  // Download a Telegram document to a temp file and return its utf8 text.

  async downloadDocumentText(fileId, fallbackName) {
    const file = await this.call("getFile", { file_id: fileId });
    if (!file || !file.file_path) throw new Error("telegram did not return a file path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vex-doc-"));
    const target = path.join(dir, fallbackName || "file.txt");
    const url = `https://api.telegram.org/file/bot${this.token}/${file.file_path}`;
    const https = require("https");
    const body = await new Promise((resolve, reject) => {
      https.get(url, (res) => {
        if (res.statusCode !== 200) { reject(new Error("telegram file download returned " + res.statusCode)); return; }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve(Buffer.concat(chunks)));
      }).on("error", reject);
    });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(target, body);
    return fs.readFileSync(target, "utf8").trim();
  }

  async send(text, extra = {}) {
    if (!this.adminIds || !this.adminIds.length) return null;
    // reply only to the admin who is acting; a system notice with no actor
    // goes to the first admin, never both — the two admins are isolated.
    const target = this.replyTo || this.adminIds[0];
    const payload = {
      chat_id: target,
      text: String(text).slice(0, 4000),
      parse_mode: "Markdown",
      disable_web_page_preview: true,
      ...extra,
    };
    try {
      return await this.call("sendMessage", payload);
    } catch {
      delete payload.parse_mode;
      try { return await this.call("sendMessage", payload); }
      catch (err) { console.error("[tg] send failed:", err.message); return null; }
    }
  }


  notify(text) {
    return this.send(text);
  }

  // A button tap must be acknowledged or Telegram keeps showing a spinner on
  // the button. `alert` shows the text as a popup instead of a toast.
  async answerCallback(callbackId, text = "", alert = false) {
    if (!callbackId) return;
    try {
      await this.call("answerCallbackQuery", {
        callback_query_id: callbackId,
        ...(text ? { text: String(text).slice(0, 200), show_alert: alert } : {}),
      });
    } catch (err) {
      console.error("[tg] answerCallback failed:", err.message);
    }
  }

  // Rewrite the message the button lives on, so the keyboard reflects the new
  // state instead of leaving the old choice looking active.
  async editText(chatId, messageId, text, extra = {}) {
    try {
      return await this.call("editMessageText", {
        chat_id: chatId,
        message_id: messageId,
        text: String(text).slice(0, 4000),
        parse_mode: "Markdown",
        disable_web_page_preview: true,
        ...extra,
      });
    } catch (err) {
      console.error("[tg] edit failed:", err.message);
      return null;
    }
  }

  async start() {
    if (!this.token) throw new Error("TELEGRAM_BOT_TOKEN is not set");
    try {
      const me = await this.call("getMe");
      this.username = me.username;
      console.log(`[tg] control panel as @${me.username}`);
    } catch (err) {
      throw new Error(`telegram rejected the token: ${err.message}`);
    }
    return this;
  }

  async handle(update) {
    const callback = update && update.callback_query;
    if (callback) {
      const chatId = callback.message && callback.message.chat && callback.message.chat.id;
      const userId = callback.from && callback.from.id;
      const data = String(callback.data || "");
      if (!this.adminIds.map(String).includes(String(userId))) {
        await this.answerCallback(callback.id, "not for you", true);
        return;
      }
      await this.answerCallback(callback.id);
      try {
        await this.onCallback(data, {
          chatId,
          userId,
          messageId: callback.message && callback.message.message_id,
          callbackId: callback.id,
          control: this,
        });
      } catch (err) {
        await this.send(`that failed: ${err.message}`);
      }
      return;
    }

    const message = update && update.message;
    if (!message) return;

    const chatId = message.chat && message.chat.id;
    const userId = message.from && message.from.id;
    // a .txt persona arrives as a document with "/prompt" in the caption, so

    // the command text lives in .caption, not .text.

    const text = (message.text || message.caption || "").trim();

    this.replyTo = chatId;

    if (!this.adminIds.map(String).includes(String(userId))) {
      await this.call("sendMessage", { chat_id: chatId, text: "this bot is not for you." }).catch(
        () => {}
      );
      return;
    }

    if (!text.startsWith("/")) return;

    const parts = text.split(/\s+/);
    const name = parts[0].toLowerCase().split("@")[0];
    let arg = parts.slice(1).join(" ").trim();

    // caption-only persona upload: "/prompt" or "/promptall" plus a document.

    const doc = message.document;
    if (!arg && doc && (name === "/prompt" || name === "/promptall")) {
      const fname = String(doc.file_name || "prompt.txt");
      if (!/\.(txt|md)$/i.test(fname)) {
        await this.send(`*${name}* wants a .txt or .md file, not ${fname}.`);
        return;
      }
      try {
        const body = await this.downloadDocumentText(doc.file_id, fname);
        if (!body) {
          await this.send("that file is empty.");
          return;
        }
        arg = body;
      } catch (err) {
        await this.send(`could not use that file: ${err.message}`);
        return;
      }
    }

    try {
      await this.onCommand(name, arg, { chatId, userId, message });
    } catch (err) {
      await this.send(`that failed: ${err.message}`);
    }
  }

  stop() {}
}

module.exports = { Control, HELP };
