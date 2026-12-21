"use strict";

const fs = require("fs");
const path = require("path");
const config = require("./config");
const { postJson, request } = require("./http");

const API = "https://api.telegram.org";
const API_FILE = "https://api.telegram.org";

// Legacy Telegram Markdown wants *single* asterisks for bold; the model and

// the prompt write double . Left alone, Telegram renders the asterisks

// literally. This mirrors forWhatsApp in start.js.

function forTelegram(text) {
  return String(text || "")
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/^#{1,6}\s+/gm, "");
}

class Telegram {
  constructor(opts) {
    this.token = opts.token;
    this.botName = String(opts.botName || "mills").toLowerCase();
    this.onMessage = opts.onMessage || (() => {});
    this.onControlUpdate = opts.onControlUpdate || (() => {});
    this.onError = opts.onError || (() => {});

    this.offset = null;
    this.running = false;
    this.username = null;
    this.allowedIds = new Set();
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

  async sendText(chatId, text, extra = {}) {
    const payload = {
      chat_id: chatId,
      text: forTelegram(String(text)).slice(0, 4000),
      parse_mode: "Markdown",
      disable_web_page_preview: true,
      ...extra,
    };

    try {
      return await this.call("sendMessage", payload);
    } catch {
      delete payload.parse_mode;
      try {
        return await this.call("sendMessage", payload);
      } catch (err) {
        console.error("[tg-chat] send failed:", err.message);
        return null;
      }
    }
  }

  // Upload a document to a chat. Telegram needs chat_id AND the file in one multipart body, and http.js multipart() only does a single field, so the body is assembled here: a chat_id text part, then the file part.

  async sendDocument(chatId, buffer, filename, mimetype = "application/octet-stream") {
    const boundary = "----vex" + Math.random().toString(16).slice(2) + Date.now();
    const head =
      "--" + boundary + "\r\n" +
      'Content-Disposition: form-data; name="chat_id"\r\n\r\n' +
      String(chatId) + "\r\n" +
      "--" + boundary + "\r\n" +
      'Content-Disposition: form-data; name="document"; filename="' + filename + '"\r\n' +
      "Content-Type: " + mimetype + "\r\n\r\n";
    const tail = "\r\n--" + boundary + "--\r\n";
    const body = Buffer.concat([Buffer.from(head, "utf8"), buffer, Buffer.from(tail, "utf8")]);

    const response = await request(API + "/bot" + this.token + "/sendDocument", {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=" + boundary },
      body,
      timeout: 120000,
    });
    let parsed;
    try { parsed = response.json(); } catch { throw new Error("telegram sendDocument: not json (" + response.status + ")"); }
    if (!parsed.ok) throw new Error(parsed.description || ("telegram sendDocument " + response.status));
    return parsed.result;
  }

  // Upload a photo inline (shows the picture, not a file bubble).

  async sendPhoto(chatId, buffer, filename, mimetype = "image/jpeg") {
    const boundary = "----vex" + Math.random().toString(16).slice(2) + Date.now();
    const head =
      "--" + boundary + "\r\n" +
      'Content-Disposition: form-data; name="chat_id"\r\n\r\n' +
      String(chatId) + "\r\n" +
      "--" + boundary + "\r\n" +
      'Content-Disposition: form-data; name="photo"; filename="' + filename + '"\r\n' +
      "Content-Type: " + mimetype + "\r\n\r\n";
    const tail = "\r\n--" + boundary + "--\r\n";
    const body = Buffer.concat([Buffer.from(head, "utf8"), buffer, Buffer.from(tail, "utf8")]);

    const response = await request(API + "/bot" + this.token + "/sendPhoto", {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=" + boundary },
      body,
      timeout: 120000,
    });
    let parsed;
    try { parsed = response.json(); } catch { throw new Error("telegram sendPhoto: not json (" + response.status + ")"); }
    if (!parsed.ok) throw new Error(parsed.description || ("telegram sendPhoto " + response.status));
    return parsed.result;
  }

  // Resolve a Telegram file_id to a downloadable path.

  async getFilePath(fileId) {
    const file = await this.call("getFile", { file_id: fileId });
    if (!file || !file.file_path) throw new Error("telegram did not return a file path");
    return file.file_path;
  }

  // Download a file_id from Telegram straight to disk.

  async downloadFile(fileId, target) {
    const filePath = await this.getFilePath(fileId);
    const url = API_FILE + "/file/bot" + this.token + "/" + filePath;
    const response = await request(url, { timeout: 60000 });
    if (response.status !== 200) {
      throw new Error("telegram file download returned " + response.status);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, response.buffer);
    return target;
  }

  // Show "typing…" in the chat. Telegram clears it after ~5s; call again.

  async typing(chatId) {
    try {
      await this.call("sendChatAction", { chat_id: chatId, action: "typing" }, 15000);
    } catch {
      // cosmetic; a failed typing action must never break a turn

    }
  }

  setAdminId(id) {
    this.adminIds = String(id).split(/[,\s]+/).filter(Boolean);
    this.adminId = this.adminIds[0] || null;
  }

  isAdmin(userId) {
    const ids = this.adminIds || (this.adminId ? [this.adminId] : []);
    return ids.map(String).includes(String(userId));
  }

  async start() {
    if (!this.token) throw new Error("TELEGRAM_BOT_TOKEN is not set");
    this.running = true;

    try {
      const me = await this.call("getMe");
      this.username = me.username;
      console.log(`[tg-chat] messaging as @${me.username}`);
    } catch (err) {
      throw new Error(`telegram rejected the token: ${err.message}`);
    }

    this.loop().catch((err) => {
      console.error("[tg-chat] poll loop died:", err.message);
      this.onError(err);
    });
    return this;
  }

  async loop() {
    while (this.running) {
      try {
        const updates = await this.call(
          "getUpdates",
          {
            timeout: 45,
            offset: this.offset || undefined,
            allowed_updates: ["message", "callback_query"],
          },
          70000
        );

        for (const update of updates || []) {
          this.offset = update.update_id + 1;
          this.handle(update).catch((err) => console.error("[tg-chat] handler:", err.message));
        }
      } catch (err) {
        const text = String(err.message || err);
        if (/409|Conflict|terminated by other getUpdates/.test(text)) {
          console.error(
            "[tg-chat] another bot is polling this token. two pollers cannot share one " +
              "token — stop the other one, then restart this."
          );
          this.running = false;
          return;
        }
        if (/abort|timeout/i.test(text)) continue;
        console.error("[tg-chat] poll error:", text);
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }
  }

  async handle(update) {
    // A button tap carries no message of its own: the only thing to do is hand
    // it to the control panel, which knows what each keyboard was for.
    if (update.callback_query) {
      try {
        await this.onControlUpdate(update);
      } catch (err) {
        console.error("[tg-chat] callback handler error:", err.message);
      }
      return;
    }

    const message = update.message;
    if (!message) return;

    const chatId = message.chat && message.chat.id;
    const userId = message.from && message.from.id; console.log("[IDSEEN]", userId, message.from && message.from.username);
    const text = (message.text || message.caption || "").trim();

    if (!this.isAdmin(userId)) {
      await this.sendText(chatId, "this bot is for the admin only.");
      return;
    }

    // Admin slash-commands belong to the control panel.

    if (text.startsWith("/")) {
      // Shared control commands are handled by Mills only; otherwise both bot
      // identities would answer the same group slash-command.
      if (this.botName === "favour") return;
      try {
        await this.onControlUpdate(update);
      } catch (err) {
        console.error("[tg-chat] control handler error:", err.message);
        await this.sendText(chatId, "command failed: " + err.message);
      }
      return;
    }

    // A photo or document carries no .text. Without this the file is dropped

    // before it ever reaches the handler — the bug where sent files vanished.

    const media = this.describeMedia(message);
    if (!text && !media) return;

    const msg = {
      chatId,
      userId,
      text,
      media,
      platform: "telegram",
      username: message.from && message.from.username,
      firstName: message.from && message.from.first_name,
      botName: this.botName,
      botUsername: this.username,
      telegramClient: this,
      chatType: message.chat && message.chat.type,
      messageId: message.message_id,
      replyToUsername: message.reply_to_message && message.reply_to_message.from && message.reply_to_message.from.username,
    };

    try {
      await this.onMessage(msg);
    } catch (err) {
      console.error("[tg-chat] message handler error:", err.message);
      await this.sendText(chatId, "error: " + err.message);
    }
  }

  // Turn a Telegram photo/document/video into {kind, fileId, name, mime}.

  describeMedia(message) {
    // Mirrors the Python bot's _pick_attachment: an ordered list, each with a

    // fallback filename, and photos chosen by file_size rather than position.

    const ATTACHMENTS = [
      ["document", null],
      ["video", "video.mp4"],
      ["video_note", "videonote.mp4"],
      ["audio", "audio.mp3"],
      ["voice", "voice.ogg"],
      ["animation", "animation.mp4"],
      ["sticker", "sticker.webp"],
    ];

    for (const [key, fallback] of ATTACHMENTS) {
      const payload = message[key];
      if (!payload) continue;
      const item = Object.assign({}, payload);
      if (!item.file_name) item.file_name = fallback || "file";
      return {
        kind: key === "document" ? "document" : key,
        fileId: item.file_id,
        name: item.file_name,
        mime: item.mime_type || "application/octet-stream",
      };
    }

    const photos = message.photo;
    if (Array.isArray(photos) && photos.length) {
      const biggest = photos.reduce((a, b) => ((b.file_size || 0) > (a.file_size || 0) ? b : a));
      return { kind: "image", fileId: biggest.file_id, name: "photo.jpg", mime: "image/jpeg" };
    }

    return null;
  }

  stop() {
    this.running = false;
  }
}

module.exports = { Telegram };
