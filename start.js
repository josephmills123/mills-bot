#!/usr/bin/env node
"use strict";
// Mills: WhatsApp + Telegram agent. node start.js run it node start.js --pair +2348012345678 pair a number on the spot WhatsApp and Telegram both carry conversations. Telegram also serves as the control panel: pairing, status, logout. Only ADMIN_ID can drive the control panel.


const fs = require("fs");
const path = require("path");

const config = require("./src/config");
const authModule = require("./src/auth");
const { Allowed } = require("./src/allowed");
const { Client } = require("./src/client");
const { Agent } = require("./src/agent");
const stateStore = require("./src/state");
const users = require("./src/users");
const cron = require("./src/cron");
const quota = require("./src/quota");
const commands = require("./src/commands");
const prompt = require("./src/prompt");
const models = require("./src/models");
const vision = require("./src/vision");
const voice = require("./src/voice");
const { WhatsApp } = require("./src/whatsapp");
const { Telegram } = require("./src/telegram");
const { Control, HELP } = require("./src/control");
const { McpQueue } = require("./src/mcp_queue");
const netTools = require("./src/net_tools");

config.loadEnv();

const BANNER = "Mills running. whatsapp + telegram messaging + telegram control.";

function stamp() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

function log(...args) {
  console.log(stamp(), ...args);
}

// Split a long message on paragraph or sentence boundaries.

function chunks(text, limit = 3500) {
  const body = String(text || "");
  if (body.length <= limit) return [body];

  const out = [];
  let rest = body;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n\n", limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf(". ", limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf(" ", limit);
    if (cut <= 0) cut = limit;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

// WhatsApp does not render markdown; keep bold and drop the rest.

function forWhatsApp(text) {
  return String(text || "")
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/__(.+?)__/g, "_$1_")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/`([^`]+)`/g, "$1");
}

class MillsWA {
  constructor() {
    this.auth = null;
    this.allowed = new Allowed();
    this.client = null;
    this.wa = null;
    this.telegram = null;
    this.telegramBots = new Map();
    this.controls = new Map();
    this.control = null;
    this.locks = new Map();
    this.pending = new Map();
    this.draining = new Set();
    // messages that arrived while a turn was running, waiting to be handed to
    // that turn between tool rounds. See pushSteer / takeSteer.
    this.steer = new Map();
    this.lastCode = null;
    this.lastPhone = null;
    this.stats = { in: 0, out: 0, errors: 0, startedAt: Date.now() };
    this.pendingPair = null;
    this.mcpQueue = new McpQueue();
  }

  getClient() {
    if (!this.client) {
      this.client = new Client(this.auth);
      // the saved choice wins over whatever the credentials named
      this.client.model = models.current(this.client.model);
    }
    return this.client;
  }

  // The model menu: one button per allowed model, the active one ticked.
  modelMenuText() {
    return `*model*\n\nactive · \`${this.getClient().model}\`\n\npick one:`;
  }

  modelMenu() {
    const active = this.getClient().model;
    const rows = models.available().map((name) => [
      { text: (name === active ? "✅ " : "") + name, callback_data: "model:" + name },
    ]);
    rows.push([{ text: "close", callback_data: "model:close" }]);
    return { reply_markup: { inline_keyboard: rows } };
  }

  async controlCallback(data, ctx) {
    const action = String(data || "");
    if (action === "model:close") {
      await ctx.control.editText(ctx.chatId, ctx.messageId, "*model*\n\nactive · `" + this.getClient().model + "`");
      return;
    }
    if (!action.startsWith("model:")) return;

    const name = action.slice("model:".length);
    try {
      const selected = models.set(name);
      this.getClient().model = selected;
      await ctx.control.editText(ctx.chatId, ctx.messageId, this.modelMenuText(), this.modelMenu());
    } catch (err) {
      await ctx.control.answerCallback(ctx.callbackId, err.message, true);
    }
  }

  async boot() {
    this.auth = authModule.load();

    const botConfigs = [
      { name: "mills", token: config.env("TELEGRAM_BOT_TOKEN") },
      { name: "favour", token: config.env("FAVOUR_TELEGRAM_BOT_TOKEN") },
    ].filter((entry) => entry.token);
    if (!botConfigs.length) throw new Error("TELEGRAM_BOT_TOKEN is required (Mills bot)");

    // Each Telegram identity has its own token and exactly one polling loop.
    // Both share the same agent runtime, admin allow-list and group workspace.
    for (const entry of botConfigs) {
      const control = new Control(entry.token, {
        onCommand: (name, arg) => this.command(name, arg),
        onCallback: (data, ctx) => this.controlCallback(data, ctx),
      });
      await control.start();
      const telegram = new Telegram({
        token: entry.token,
        botName: entry.name,
        onMessage: (msg) => this.incomingTelegram(msg),
        onControlUpdate: (update) => control.handle(update),
        onError: (err) => log(entry.name + " telegram error:", err.message),
      });
      telegram.setAdminId(config.env("ADMIN_ID"));
      await telegram.start();
      this.controls.set(entry.name, control);
      this.telegramBots.set(entry.name, telegram);
    }
    this.telegram = this.telegramBots.get("mills") || this.telegramBots.values().next().value;
    this.control = this.controls.get("mills") || this.controls.values().next().value;

    this.wa = new WhatsApp({
      authDir: path.join(config.ROOT, "auth"),
      onPairingCode: (code, phone) => this.deliverCode(code, phone),
      onOpen: (info) => this.opened(info),
      onClose: (reason) => this.closed(reason),
      onMessage: (msg) => this.incomingWhatsApp(msg),
    });

    await this.wa.start();
    this.mcpQueue.start(this.getClient());
    log(BANNER);

    // Scheduled jobs wake here. A job fires as a subagent, so the work happens
    // off the message loop and the conversation stays responsive — which is the
    // whole point of having them. The result is delivered to the person who
    // scheduled it, over whichever platform they are on.
    cron.start(
      async (userId, job) => {
        const text = job.last_result && /^ran as /.test(job.last_result) ? job.last_result : null;
        if (!text) return;

        const subagentId = text.replace(/^ran as /, "");
        const note =
          `*scheduled job fired* — ${cron.describe(job)}\n\n` +
          `${String(job.task || "").slice(0, 300)}\n\n` +
          `it is running as ${subagentId}. ask for it with ` +
          `\`subagent status ${subagentId}\` and I will bring back what it found.`;

        try {
          await this.deliverTo(userId, note);
        } catch (err) {
          log("could not deliver a scheduled job notice:", err.message);
        }
      },
      () => users.recipients()
    );
    log("telegram bots:", [...this.telegramBots.keys()].join(", "), "| admins:", config.env("ADMIN_ID") || "(ADMIN_ID not set)");

    const phone = process.argv.includes("--pair")
      ? process.argv[process.argv.indexOf("--pair") + 1]
      : null;

    if (phone) {
      await this.requestPairing(phone);
    } else if (!this.wa.isPaired()) {
      // creds on disk that never registered look like a pairing but are not.

      // saying "reconnecting" here hid the real state and left it stuck.

      await this.control.notify(
        "*Mills is up, not paired.*\n\nSend `/pair <phone>` with the number, digits and country code. I will reply with an 8-character code to type into WhatsApp under Linked Devices → Link with phone number."
      );
    } else {
      await this.control.notify("*Mills restarted.* Reconnecting to WhatsApp.");
    }
  }

  // ------------------------------------------------------------ pairing

  async requestPairing(phone) {
    const digits = String(phone || "").replace(/[^\d]/g, "");
    if (!digits) {
      await this.control.notify("give me a number: `/pair 2348012345678`");
      return;
    }
    if (this.wa.connected) {
      await this.control.notify(
        "already paired and connected.\n\nthis bot links *one* number at a time. " +
          "`/logout` first if you want to switch to a different one."
      );
      return;
    }

    // a half-finished pairing on disk blocks every new code, so it is cleared

    // and the socket restarted before asking again. Without this, `/pair`

    // failed the same way forever and looked like WhatsApp refusing.

    if (this.wa.clearStalePairing()) {
      await this.control.notify("cleared a half-finished pairing, starting fresh…");
      try {
        await this.wa.start({ freshPair: true });
      } catch (err) {
        await this.control.notify(`could not restart the socket: ${err.message}`);
        return;
      }
    }

    await this.control.notify(`asking WhatsApp for a pairing code for *${digits}*…`);

    try {
      const { code } = await this.wa.requestPairing(digits);
      this.deliverCode(code, digits);
    } catch (err) {
      this.stats.errors += 1;
      await this.control.notify(`could not get a code: ${err.message}`);
    }
  }

  async deliverCode(code, phone) {
    this.lastCode = code;
    this.lastPhone = phone;
    await this.control.notify(
      `*pairing code*  \`${code}\`\n\n` +
        `number · ${phone}\n\n` +
        "on the phone: WhatsApp → Settings → Linked Devices → Link a Device → " +
        "*Link with phone number instead*, then type that code.\n\n" +
        "it expires in a few minutes. `/code` shows it again."
    );
  }

  async opened(info) {
    this.stats.errors = 0;
    log("whatsapp connected as", (info && info.id) || "unknown");
    const now = Date.now();
    if (!this._lastOpenNotify || now - this._lastOpenNotify > 3600000) {
      this._lastOpenNotify = now;
      await this.control.notify(
        `*whatsapp connected* ✅\n\n${(info && info.name) || ""} ${(info && info.id) || ""}\n\n` +
          "DMs answer everything. In groups I only speak when mentioned or replied to."
      );
    }
  }

  async closed(reason) {
    log("whatsapp closed:", reason);
    if (reason === "logged_out") {
      // WhatsApp revoked this device. The creds on disk are now dead, and a dead

      // creds file blocks every future pairing — so they go immediately rather

      // than waiting for the next /pair to discover it.

      this.wa.wipeRevoked();
      await this.control.notify(
        "*whatsapp unlinked.*\n\n" +
          "WhatsApp revoked this device. the dead session has been cleared, so " +
          "`/pair <phone>` will work straight away.\n\n" +
          "if the same number is also linked to another bot, only one of them " +
          "can stay connected — unlink it there first."
      );
      return;
    }
    if (reason === "needs_pairing") {
      const now = Date.now();
      if (!this._lastPairNotify || now - this._lastPairNotify > 3600000) {
        this._lastPairNotify = now;
        await this.control.notify("*not paired.* Send `/pair <phone>` to get a code.");
      }
      return;
    }
    // anything else is transient; baileys reconnects on its own

  }

  // ------------------------------------------------------------ messages

  async incomingWhatsApp(message) {
    if (!this.wa.shouldAnswer(message, this.allowed)) {
      // silence is the correct answer here. a reply would confirm the bot is

      // live to someone who is not on the list.

      
      // every identity is logged, because WhatsApp may address the sender by

      // LID only. without the phone form here, "who is this?" has no answer

      // and the operator cannot add them.

      const ids = [message.senderPhone, message.sender, message.chatPhone, message.chatId]
        .filter(Boolean)
        .filter((v, i, a) => a.indexOf(v) === i);
      log("ignored a message from", ids.join(" | "));
      return;
    }

    const userId = String(message.sender || message.chatId).split("@")[0];
    users.touch(userId, null, message.pushName);

    // a shared prompt file: "/promptall" as the caption, same treatment

    if (
      config.isAdmin(userId) &&
      message.media &&
      message.media.kind === "document" &&
      String(message.text || "").toLowerCase().startsWith("/promptall")
    ) {
      const name = String(message.media.name || "prompt.txt");
      if (!/\.(txt|md)$/i.test(name)) {
        await this.reply(message.chatId, "that is not a text file. send the shared persona as .txt or .md.");
        return;
      }
      const target = path.join(config.userWorkspace(userId), `shared-${Date.now()}.txt`);
      try {
        await this.wa.downloadMedia(message, target);
        const body = require("fs").readFileSync(target, "utf8").trim();
        if (!body) {
          await this.reply(message.chatId, "that file is empty.");
          return;
        }
        prompt.setGlobal(body);
        await this.reply(
          message.chatId,
          `*shared persona replaced from* ${name} (${body.length} chars). the tool manual sits below it.\n\n` +
            "It applies from each person's next message. your own prompt is untouched."
        );
      } catch (err) {
        await this.reply(message.chatId, `could not use that file: ${err.message}`);
      }
      return;
    }

    // a prompt file: "/prompt" as the caption turns the upload into the persona

    if (
      (config.isAdmin(userId) || this.allowed.has(userId)) &&
      message.media &&
      message.media.kind === "document" &&
      String(message.text || "").toLowerCase().startsWith("/prompt")
    ) {
      const name = String(message.media.name || "prompt.txt");
      if (!/\.(txt|md)$/i.test(name)) {
        await this.reply(message.chatId, "that is not a text file. send the persona as .txt or .md.");
        return;
      }
      const target = path.join(config.userWorkspace(userId), `persona-${Date.now()}.txt`);
      try {
        await this.wa.downloadMedia(message, target);
        const body = require("fs").readFileSync(target, "utf8").trim();
        if (!body) {
          await this.reply(message.chatId, "that file is empty.");
          return;
        }
        prompt.setCustom(userId, body);
        await commands.wipe(userId, false, this.getClient());
        await this.reply(
          message.chatId,
          `*persona replaced from* ${name} (${body.length} chars). the tool manual sits below it.\n\n` +
            "Fresh chat, so it applies from your next message."
        );
      } catch (err) {
        await this.reply(message.chatId, `could not use that file: ${err.message}`);
      }
      return;
    }

    // Persona switching is handled locally so it costs no model/API call.
    const switchMatch = String(message.text || "").trim().match(/^\.switch\s+(mills|favour|both)\s*$/i);
    if (switchMatch) {
      const selected = prompt.setActiveAgent(userId, switchMatch[1]);
      const session = stateStore.ensureSession(userId);
      session.session_id = null; session.parent_message_id = null; session.sent_system = false; session.history = [];
      stateStore.save(userId, session);
      await this.reply(message.chatId, `Switched to *${selected === "both" ? "Mills + Favour" : selected[0].toUpperCase() + selected.slice(1)}*. Fresh session started.`);
      return;
    }

    // Common call words select the named persona for this turn/session.
    const callMatch = String(message.text || "").match(/^\s*@?(mills|favour|both)\s*[:,]?\s+/i);
    if (callMatch && !/^\.switch\b/i.test(String(message.text || ""))) {
      const called = callMatch[1].toLowerCase();
      if (called !== prompt.activeAgent(userId)) {
        prompt.setActiveAgent(userId, called);
        const session = stateStore.ensureSession(userId);
        session.session_id = null; session.parent_message_id = null; session.sent_system = false; session.history = [];
        stateStore.save(userId, session);
      }
    }

    // a command is answered here, not by the model

    const commandReply = await commands.handle(
      message.text,
      userId,
      this.getClient(),
      this.allowed
    );
    if (commandReply !== null) {
      await this.reply(message.chatId, commandReply);
      return;
    }

    if (users.overQuota(userId)) {
      await this.reply(
        message.chatId,
        "you have hit today's message limit. it resets at midnight.\n" + users.quotaLine(userId)
      );
      return;
    }

    if (quota.blocked(userId)) {
      await this.reply(
        message.chatId,
        `that is your lot for this hour.\n\n` +
          `it resets ${quota.untilReset(userId)}.\n\n` +
          "nothing is lost. this chat is saved, so when you come back we carry on from exactly where we stopped."
      );
      return;
    }

    // One turn at a time per person, but a message that arrives mid-turn is

    // handed to that turn rather than parked behind it — see pushSteer.

    if (this.locks.get(userId) && !this.draining.has(userId)) {
      this.holdMidTurn(userId, message.chatId, message.text, () => this.incomingWhatsApp(message));
      return;
    }

    this.locks.set(userId, true);
    this.stats.in += 1;

    // If this person browses, start the browser now rather than when the first

    // tool call needs it. Chromium's launch is most of the wait, and it can

    // happen while the model is still thinking.

    try {
      require("./src/browser_session").prewarm(userId);
    } catch {
      // a cold browser is not a broken turn

    }

    try {
      const text = await this.preparePrompt(message, userId);
      if (!text) return;

      // show "typing…" while the model works, and keep it alive: WhatsApp

      // clears the indicator after a few seconds, so a long turn would look

      // dead halfway through.

      await this.wa.typing(message.chatId);
      const typingTicker = setInterval(() => {
        this.wa.typing(message.chatId).catch(() => {});
      }, 8000);
      if (typingTicker.unref) typingTicker.unref();

      let answer;
      let files;
      try {
        const agent = new Agent(this.getClient(), userId, {
          // what the person says while this turn runs, picked up between rounds

          takeSteer: () => this.takeSteer(userId),
          // a reply to something said mid-job goes out the moment it exists

          out: async (chunk) => {
            const said = String(chunk || "").trim();
            if (!said) return;
            for (const piece of chunks(forWhatsApp(said))) {
              await this.reply(message.chatId, piece);
            }
          },
        });
        ({ text: answer, files } = await agent.turn(text, message.refFileIds || []));
      } finally {
        clearInterval(typingTicker);
        await this.wa.stopTyping(message.chatId);
      }

      for (const piece of chunks(forWhatsApp(answer))) {
        await this.reply(message.chatId, piece);
      }

      await this.sendQueuedFiles(message.chatId, userId, "whatsapp");
      if (files.length) log("sent", files.length, "file(s)");
      this.stats.out += 1;
    } catch (err) {
      this.stats.errors += 1;
      log("turn failed:", err.message);
      await this.reply(message.chatId, `something went wrong on my end: ${err.message}`);
    } finally {
      this.locks.delete(userId);
      await this.drain(userId);
    }
  }

  async incomingTelegram(message) {
    const userId = String(message.userId);
    const chatId = message.chatId;
    const telegram = message.telegramClient || this.telegram;
    const botName = String(message.botName || "mills").toLowerCase();
    let messageText = String(message.text || "").trim();
    const group = message.chatType === "group" || message.chatType === "supergroup";
    const callMatch = messageText.match(/^\s*@?(mills|favour|both)\s*[:,]?\s*/i);
    const called = callMatch ? callMatch[1].toLowerCase() : null;

    // In groups each bot handles only its own invocation. @Both is processed
    // once by Mills, so two polling bots never duplicate or loop replies.
    if (group) {
      const botMention = message.botUsername && messageText.toLowerCase().includes("@" + message.botUsername.toLowerCase());
      const repliedToThisBot = message.replyToUsername && message.botUsername && String(message.replyToUsername).toLowerCase() === String(message.botUsername).toLowerCase();
      const isSwitch = /^\.switch\s+(mills|favour|both)\s*$/i.test(messageText);
      if (isSwitch) {
        if (botName !== "mills") return;
      } else if (called) {
        if (called === "both" && botName !== "mills") return;
        if (called !== "both" && called !== botName) return;
        messageText = messageText.replace(/^\s*@?(mills|favour|both)\s*[:,]?\s*/i, "").trim();
      } else if (!botMention && !repliedToThisBot) {
        return;
      }
    } else if (called) {
      messageText = messageText.replace(/^\s*@?(mills|favour|both)\s*[:,]?\s*/i, "").trim();
    }

    users.touch(userId, null, message.firstName || message.username);

    const switchMatch = messageText.match(/^\.switch\s+(mills|favour|both)\s*$/i);
    if (switchMatch) {
      const selected = prompt.setActiveAgent(userId, switchMatch[1]);
      const session = stateStore.ensureSession(userId);
      session.session_id = null; session.parent_message_id = null; session.sent_system = false; session.history = [];
      stateStore.save(userId, session);
      await telegram.sendText(chatId, `Switched to *${selected === "both" ? "Mills + Favour" : selected[0].toUpperCase() + selected.slice(1)}*. Fresh session started.`);
      return;
    }
    const turnAgent = called || botName;
    if (turnAgent !== prompt.activeAgent(userId)) {
      prompt.setActiveAgent(userId, turnAgent);
      const session = stateStore.ensureSession(userId);
      session.session_id = null; session.parent_message_id = null; session.sent_system = false; session.history = [];
      stateStore.save(userId, session);
    }

    // a command is answered here, not by the model

    const commandReply = await commands.handle(
      messageText,
      userId,
      this.getClient(),
      this.allowed
    );
    if (commandReply !== null) {
      await telegram.sendText(chatId, commandReply);
      return;
    }

    if (users.overQuota(userId)) {
      await telegram.sendText(
        chatId,
        "you have hit today's message limit. it resets at midnight.\n" + users.quotaLine(userId)
      );
      return;
    }

    if (quota.blocked(userId)) {
      await telegram.sendText(
        chatId,
        `that is your lot for this hour.\n\n` +
          `it resets ${quota.untilReset(userId)}.\n\n` +
          "nothing is lost. this chat is saved, so when you come back we carry on from exactly where we stopped."
      );
      return;
    }

    // One turn at a time per person, but a message that arrives mid-turn is

    // handed to that turn rather than parked behind it — see pushSteer.

    if (this.locks.get(userId) && !this.draining.has(userId)) {
      this.holdMidTurn(userId, chatId, messageText, () => this.incomingTelegram(message));
      return;
    }

    this.locks.set(userId, true);
    this.stats.in += 1;

    try {
      require("./src/browser_session").prewarm(userId);
    } catch {
      // a cold browser is not a broken turn

    }

    try {
      // show "typing…" while the model works. Telegram clears the indicator

      // after a few seconds, so keep it alive for the length of the turn.

      await telegram.typing(chatId);
      const typingTicker = setInterval(() => {
        telegram.typing(chatId).catch(() => {});
      }, 4000);
      if (typingTicker.unref) typingTicker.unref();

      let result;
      try {
        const agent = new Agent(this.getClient(), userId, {
          takeSteer: () => this.takeSteer(userId),
          out: async (chunk) => {
            const said = String(chunk || "").trim();
            if (!said) return;
            for (const part of chunks(said, 4000)) {
              await telegram.sendText(chatId, part);
            }
          },
        });
        const prepared = await this.prepareTelegramPrompt({ ...message, text: messageText }, userId);
        if (!prepared) {
          await telegram.sendText(chatId, "that came through empty. send it again.");
          return;
        }
        result = await agent.turn(prepared, message.refFileIds || []);
      } finally {
        clearInterval(typingTicker);
      }

      for (const part of chunks(result.text, 4000)) {
        this.stats.out += 1;
        await telegram.sendText(chatId, part);
      }

      // send any files the agent queued. This used to print the filename as

      // text and never send the file — the outbox was written and forgotten.

      if (result.files && result.files.length) {
        await this.sendQueuedFiles(chatId, userId, "telegram", telegram);
        log("sent", result.files.length, "file(s) on telegram");
      }
    } catch (err) {
      this.stats.errors += 1;
      log("agent error:", err.message);
      await telegram.sendText(chatId, `error: ${err.message}`);
    } finally {
      this.locks.delete(userId);
      // a steer that arrived too late to be picked up still gets answered

      this.releaseUnansweredSteer(userId);
      await this.drain(userId);
    }
  }

  // Download Telegram media into the workspace and upload images for vision.

  async prepareTelegramPrompt(message, userId) {
    let text = message.text || "";
    if (!message.media) return text.trim();

    const media = message.media;
    const ext = media.name && path.extname(media.name);
    const name = media.name || (media.kind + "-" + Date.now() + (ext || ""));
    const target = path.join(config.userWorkspace(userId), name);

    try {
      await (message.telegramClient || this.telegram).downloadFile(media.fileId, target);
      if (media.kind === "image") {
        const refs = await vision.uploadForClient(this.getClient(), target);
        message.refFileIds = refs;
      }
      if (media.kind === "voice" || media.kind === "audio") {
        const heard = await voice.transcribe(target);
        text = [text, voice.asPrompt(heard)].filter(Boolean).join("\n\n");
        message.media.transcript = heard.ok ? heard.text : null;
      } else if (["video", "video_note", "animation"].includes(media.kind) || /\.(mp4|m4v|mov|mkv|webm)$/i.test(name)) {
        const watched = await netTools.video(userId, { action: "watch", input: name, max_frames: 16 });
        const frameLine = String(watched).split(/\r?\n/).find((line) => line.startsWith("Frames extracted")) || "";
        const frames = frameLine.replace(/^Frames extracted \(inspect all\):\s*/, "").split(", ").filter((item) => item && item !== "none");
        const refs = [];
        for (const frame of frames.slice(0, 16)) {
          try { refs.push(...await vision.uploadForClient(this.getClient(), path.join(config.userWorkspace(userId), frame))); }
          catch (err) { log("video frame upload failed:", frame, err.message); }
        }
        message.refFileIds = refs;
        text = [text, "Watch the attached timestamped frames from this video and use this processing report:", watched].filter(Boolean).join("\n\n");
      }
      if (!text) text = "sent " + name;
    } catch (err) {
      log("telegram media download failed:", err.message);
      if (!text) text = "(they sent a " + media.kind + " that could not be downloaded)";
    }
    return text.trim();
  }

  async preparePrompt(message, userId) {
    let text = message.text || "";

    if (message.media && message.media.kind === "image") {
      const name = `photo-${Date.now()}.jpg`;
      const target = path.join(config.userWorkspace(userId), name);
      try {
        await this.wa.downloadMedia(message, target);
        const refs = await vision.uploadForClient(this.getClient(), target);
        message.refFileIds = refs;
        text = text || `sent ${name}`;
      } catch (err) {
        log("image upload failed:", err.message);
        text = text || "(they sent an image but it could not be downloaded)";
      }
    } else if (message.media && (message.media.kind === "audio" || message.media.kind === "voice")) {
      // A voice note is spoken words, not a file. Download it, turn it into

      // text, and hand the model the words with a tag saying they were spoken —

      // so it answers a talking person instead of describing an attachment.

      const name = `voice-${Date.now()}.ogg`;
      const target = path.join(config.userWorkspace(userId), name);
      try {
        await this.wa.downloadMedia(message, target);
        const heard = await voice.transcribe(target);
        text = [text, voice.asPrompt(heard)].filter(Boolean).join("\n\n");
        message.media.transcript = heard.ok ? heard.text : null;
      } catch (err) {
        log("voice note failed:", err.message);
        text = text || "[voice message — it could not be downloaded]";
      }
    } else if (message.media) {
      const ext = (message.media.name && path.extname(message.media.name)) || "";
      const name = message.media.name || `${message.media.kind}-${Date.now()}${ext}`;
      const target = path.join(config.userWorkspace(userId), name);
      try {
        await this.wa.downloadMedia(message, target);
        text = text || `sent ${name}`;
      } catch (err) {
        log("media download failed:", err.message);
        text = text || `(they sent a ${message.media.kind} that could not be downloaded)`;
      }
    }

    return text.trim();
  }


  // A message that arrived while a turn was running. With words, it is handed to that turn, which answers it between tool rounds. A bare file cannot be steered into a turn mid-flight, so it waits its turn. This was duplicated in both handlers, and one copy referred to a variable that did not exist in its scope — so every message sent mid-turn crashed the handler with "msg is not defined". One helper, one place to be wrong.

  holdMidTurn(userId, chatId, text, work) {
    const said = String(text || "").trim();
    if (said) {
      this.pushSteer(userId, { chatId, text: said, work });
      return "steered";
    }
    const queue = this.pending.get(userId) || [];
    queue.push({ chatId, work });
    this.pending.set(userId, queue);
    return "queued";
  }

  // Hold a message for the turn that is currently running. The old behaviour answered "queued behind the one I am on" and made the person wait for a whole turn to end. That is a placeholder, not a reply. Now the message is held here, the running turn collects it between tool rounds, answers it, and carries on with the job. `work` is the fallback: if the turn finishes before it ever reaches another tool round, the message still has to be answered, so it is queued normally.

  pushSteer(userId, entry) {
    const held = this.steer.get(userId) || [];
    held.push({ consumed: false, ...entry });
    this.steer.set(userId, held);
  }

  // Hand the running turn everything said to it, and mark it answered.

  takeSteer(userId) {
    const held = this.steer.get(userId) || [];
    if (!held.length) return [];
    this.steer.delete(userId);
    for (const entry of held) entry.consumed = true;
    return held.map((entry) => entry.text).filter(Boolean);
  }

  // Anything the running turn never got to. These go back on the queue so the message is answered after all — a steer that arrives too late to be picked up must not vanish.

  releaseUnansweredSteer(userId) {
    const held = this.steer.get(userId) || [];
    this.steer.delete(userId);
    const left = held.filter((entry) => !entry.consumed && entry.work);
    if (!left.length) return;
    const queue = this.pending.get(userId) || [];
    for (const entry of left) queue.push({ chatId: entry.chatId, work: entry.work });
    this.pending.set(userId, queue);
  }

  // Run whatever was queued while a turn was in progress.

  async drain(userId) {
    const queue = (this.pending && this.pending.get(userId)) || [];
    if (!queue.length) return;

    const next = queue.shift();
    if (queue.length) this.pending.set(userId, queue);
    else this.pending.delete(userId);

    this.locks.set(userId, true);
    this.draining.add(userId);
    try {
      await next.work();
    } catch (err) {
      log("a queued turn failed:", err.message);
    } finally {
      this.draining.delete(userId);
      this.locks.delete(userId);
      await this.drain(userId);
    }
  }

  // Send a message to a person by their id, on whichever platform they use. WhatsApp ids are bare numbers; Telegram ids arrive as `tg:<id>`. A scheduled job only knows the user id it was created under, so the routing lives here rather than in every caller.

  async deliverTo(userId, text) {
    const id = String(userId || "");
    if (!id) return false;

    if (id.startsWith("tg:")) {
      const chatId = id.slice(3);
      if (this.telegram) {
        await this.telegram.sendText(chatId, text);
        return true;
      }
      return false;
    }

    if (/^\d+$/.test(id) && this.wa && this.wa.sock) {
      await this.reply(`${id}@s.whatsapp.net`, text);
      return true;
    }

    // a group's key is gc_<digits>, which is a room, not a person

    if (id.startsWith("gc_") && this.wa && this.wa.sock) {
      await this.reply(`${id.slice(3)}@g.us`, text);
      return true;
    }

    return false;
  }

  async reply(chatId, text) {
    for (const piece of chunks(String(text || ""))) {
      if (!piece.trim()) continue;
      try {
        await this.wa.sendText(chatId, piece);
      } catch (err) {
        log("send failed:", err.message);
      }
    }
  }

  async sendQueuedFiles(chatId, userId, platform, telegramClient = this.telegram) {
    const outbox = config.userOutbox(userId);
    const queued = fs.readdirSync(outbox).filter((name) => !name.startsWith("."));
    for (const name of queued) {
      const full = path.join(outbox, name);
      try {
        const buffer = fs.readFileSync(full);
        if (platform === "telegram") {
          const ext = (path.extname(name) || "").toLowerCase();
          const imageExts = [".jpg", ".jpeg", ".png", ".webp", ".gif"];
          if (imageExts.includes(ext)) {
            await telegramClient.sendPhoto(chatId, buffer, name);
          } else {
            await telegramClient.sendDocument(chatId, buffer, name);
          }
        } else {
          await this.wa.sendDocument(chatId, buffer, name);
        }
      } catch (err) {
        log("file send failed:", name, err.message);
      } finally {
        try {
          fs.unlinkSync(full);
        } catch {
          // already gone

        }
      }
    }
  }

  // ------------------------------------------------------------ commands

  async command(name, arg, ctx = {}) {
    switch (name) {
      case "/start":
      case "/help":
        await this.control.notify(HELP);
        return;

      case "/addsudo": {
        if (!arg) {
          await this.control.notify(
            "usage: `/addsudo 2348012345678` — digits, with country code.\n\n" +
              "this is the list of numbers Mills answers on whatsapp, in dms and in groups."
          );
          return;
        }
        try {
          const { added, number } = this.allowed.add(arg);
          await this.control.notify(
            added
              ? `*added* ${number}\n\nMills now answers this number in dms and in groups.`
              : `${number} is already on the list.`
          );
        } catch (err) {
          await this.control.notify(err.message);
        }
        return;
      }

      case "/rmsudo": {
        if (!arg) {
          await this.control.notify("usage: `/rmsudo 2348012345678`");
          return;
        }
        const gone = this.allowed.remove(arg);
        await this.control.notify(
          gone ? "removed. Mills will ignore that number from now on." : "that number is not on the list."
        );
        return;
      }

      case "/sudo": {
        const list = this.allowed.list();
        if (!list.length) {
          await this.control.notify(
            "*nobody is allowed yet.*\n\nMills answers no one until a number is added:\n" +
              "`/addsudo 2348012345678`"
          );
          return;
        }
        await this.control.notify(
          `*${list.length} number(s) allowed*\n\n` + list.map((n) => `\`${n}\``).join("\n")
        );
        return;
      }

      case "/clearsudo": {
        const count = this.allowed.clear();
        await this.control.notify(
          count
            ? `cleared ${count} number(s). Mills now answers nobody until you add one.`
            : "the list was already empty."
        );
        return;
      }

      case "/pair":
        if (!arg) {
          await this.control.notify("usage: `/pair 2348012345678` — digits, with country code.");
          return;
        }
        await this.requestPairing(arg);
        return;

      case "/code":
        if (!this.lastCode) {
          await this.control.notify("no code yet. `/pair <phone>` to get one.");
          return;
        }
        await this.control.notify(`*pairing code*  \`${this.lastCode}\`\nnumber · ${this.lastPhone}`);
        return;

      case "/status": {
        const up = Math.floor((Date.now() - this.stats.startedAt) / 1000);
        const hours = Math.floor(up / 3600);
        const mins = Math.floor((up % 3600) / 60);
        const waLinked = this.wa.connected ? "connected" : "not connected";
        await this.control.notify(
          ` *Mills*\n\n` +
            `whatsapp · ${waLinked}\n` +
            `number · ${(this.wa.me && this.wa.me.id) || "—"}\n` +
            `uptime · ${hours}h ${mins}m\n` +
            `messages in · ${this.stats.in}\n` +
            `messages out · ${this.stats.out}\n` +
            `errors · ${this.stats.errors}`
        );
        return;
      }

      case "/model":
      case "/models": {
        if (!arg) {
          await this.control.send(this.modelMenuText(), this.modelMenu());
          return;
        }
        try {
          const selected = models.set(arg);
          this.getClient().model = selected;
          await this.control.notify(`model switched to \`${selected}\`. new requests use it.`);
        } catch (err) {
          await this.control.notify(err.message);
        }
        return;
      }

      // Group admin management. The bot must itself be an admin in that group
      // with the "add new admins" right, otherwise Telegram refuses.
      case "/promote":
      case "/demote": {
        const message = ctx.message || {};
        const replied = message.reply_to_message && message.reply_to_message.from;
        const target = String(arg || "").trim() || (replied ? String(replied.id) : "");
        const chatId = ctx.chatId;
        const verb = name === "/promote" ? "promote" : "demote";

        if (!target) {
          await this.control.notify(
            `usage: \`${name} <user_id>\`\n\nor reply to that person's message with \`${name}\`. run it in the group.`
          );
          return;
        }
        if (!chatId) {
          await this.control.notify("i can't tell which chat that came from. run it in the group.");
          return;
        }

        const rights =
          name === "/promote"
            ? { can_manage_chat: true, can_delete_messages: true, can_invite_users: true, can_pin_messages: true, can_manage_video_chats: true }
            : { can_manage_chat: false, can_delete_messages: false, can_invite_users: false, can_pin_messages: false, can_manage_video_chats: false };

        try {
          await this.control.call("promoteChatMember", { chat_id: chatId, user_id: target, ...rights });
          const who = replied && String(replied.id) === target
            ? `${replied.first_name || "that user"}${replied.username ? " (@" + replied.username + ")" : ""}`
            : target;
          await this.control.notify(`*${verb}d* ${who} in this group.`);
        } catch (err) {
          await this.control.notify(
            `could not ${verb} ${target}: ${err.message}\n\n` +
              "that usually means i'm not an admin here, or the id is wrong."
          );
        }
        return;
      }

      case "/restart": {
        await this.control.notify("restarting now. back in a few seconds.");
        // Pterodactyl runs start.js under /entrypoint.sh, which exits when node

        // does; the container restarts it. So the correct move is a clean exit,

        // not spawning a second copy. Delay lets the reply flush first.

        setTimeout(() => this.shutdown("restart"), 500);
        return;
      }
      case "/logout":
        await this.control.notify("unlinking whatsapp…");
        await this.wa.logout();
        this.lastCode = null;
        await this.control.notify("done. `/pair <phone>` to link again.");
        return;

      case "/qr":
        await this.control.notify(
          "pairing codes only here. use `/pair <phone>` — it is faster than a QR and works when you are not at the screen."
        );
        return;

      case "/users": {
        const book = Object.values(users.load()).sort(
          (a, b) => (b.last_seen || 0) - (a.last_seen || 0)
        );
        const lines = [`*${book.length} user(s)*`, ""];
        for (const row of book.slice(0, 40)) {
          const handle = row.first_name || row.username || "";
          const flag = row.blocked ? " · blocked" : "";
          const spent = quota.used(row.id);
          lines.push(`\`${row.id}\` ${handle} · ${spent.toLocaleString()} tok${flag}`);
        }
        await this.control.notify(lines.join("\n"));
        return;
      }

      case "/stats": {
        const book = users.load();
        const ids = Object.keys(book);
        const total = ids.reduce((sum, id) => sum + quota.used(id), 0);
        const dayAgo = Date.now() / 1000 - 86400;
        const active = ids.filter((id) => (book[id].last_seen || 0) > dayAgo).length;
        await this.control.notify(
          `*bot stats*\nusers · ${ids.length}\nactive today · ${active}\ntokens this hour · ${total.toLocaleString()}`
        );
        return;
      }

      case "/block":
      case "/unblock":
        if (!arg) {
          await this.control.notify(`usage: \`${name} <user id>\``);
          return;
        }
        await this.control.notify(
          users.block(arg.trim(), name === "/block") ? "done" : "no such user"
        );
        return;

      case "/wipe":
        if (!arg) {
          await this.control.notify("usage: `/wipe <user id>` — clears that person's chat state.");
          return;
        }
        stateStore.resetUser(arg.trim());
        quota.clear(arg.trim());
        await this.control.notify(`wiped ${arg.trim()}`);
        return;

      case "/broadcast": {
        const text = arg.trim();
        if (!text) {
          await this.control.notify(
            "*broadcast*\n\n`/broadcast <message>`  preview and queue it\n`/broadcast send`  deliver it\n`/broadcast cancel`  drop it"
          );
          return;
        }
        if (text.toLowerCase() === "cancel") {
          const had = Boolean(this.pendingBroadcast);
          this.pendingBroadcast = null;
          await this.control.notify(had ? "dropped." : "nothing was queued.");
          return;
        }
        if (text.toLowerCase() === "send") {
          const pending = this.pendingBroadcast;
          if (!pending) {
            await this.control.notify("nothing queued. `/broadcast <message>` first.");
            return;
          }
          this.pendingBroadcast = null;
          let sent = 0;
          let failed = 0;
          for (const jid of pending.to) {
            try {
              await this.wa.sendText(jid, pending.text);
              sent += 1;
            } catch {
              failed += 1;
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          await this.control.notify(`*broadcast done*\ndelivered · ${sent}\nfailed · ${failed}`);
          return;
        }

        const to = users.recipients().map((id) => `${id}@s.whatsapp.net`);
        if (!to.length) {
          await this.control.notify("nobody to send to yet.");
          return;
        }
        this.pendingBroadcast = { text, to };
        const preview = text.length <= 600 ? text : text.slice(0, 600) + "…";
        await this.control.notify(
          `*broadcast to ${to.length} people*\n\n${preview}\n\n\`/broadcast send\` to deliver, \`/broadcast cancel\` to drop it.`
        );
        return;
      }

      case "/prompt": {
        if (!config.isAdmin(this.control.adminId)) {
          await this.control.notify("admin only.");
          return;
        }
        const userId = String(this.control.adminId);
        const body = arg.trim().toLowerCase();

        if (body === "on" || body === "enable") {
          if (!prompt.hasCustom(userId)) {
            await this.control.notify(
              "no custom prompt saved yet. send one first with `/prompt <text>`, or send a `.txt` file with `/prompt` as caption."
            );
            return;
          }
          prompt.setCustomEnabled(userId, true);
          await this.control.notify("your custom prompt is *on*. new messages use it.");
          return;
        }

        if (body === "off" || body === "disable") {
          if (!prompt.hasCustom(userId)) {
            await this.control.notify("no custom prompt to switch off.");
            return;
          }
          prompt.setCustomEnabled(userId, false);
          await this.control.notify("your custom prompt is *off*, back to default. text is kept.");
          return;
        }

        if (body === "show" || body === "read" || body === "current") {
          if (!prompt.hasCustom(userId)) {
            await this.control.notify(
              "you are on the default prompt. send `/prompt <text>` to set your own, or send a `.txt` file with `/prompt` as caption."
            );
            return;
          }
          const text = prompt.persona(userId);
          const state = prompt.customEnabled(userId) ? "on" : "off";
          const length = text.length;
          await this.control.notify(`*your prompt* — ${state} (${length} chars)\n\n${text.slice(0, 3500)}`);
          return;
        }

        if (body === "clear" || body === "reset" || body === "delete") {
          if (prompt.clearCustom(userId)) {
            await this.control.notify("cleared. back to default.");
          } else {
            await this.control.notify("no custom prompt to clear.");
          }
          return;
        }

        if (!arg) {
          await this.control.notify(
            "*your prompt*\n\n" +
              "send it one of two ways:\n\n" +
              "• `/prompt <text>` — paste it right here\n" +
              "• send a `.txt` file with `/prompt` as caption\n\n" +
              "`/prompt on` and `/prompt off` switch it live without losing the text.\n" +
              "`/prompt show` reads it, `/prompt clear` deletes it."
          );
          return;
        }

        try {
          prompt.setCustom(userId, arg);
          prompt.setCustomEnabled(userId, true);
        } catch (err) {
          await this.control.notify(`could not set it: ${err.message}`);
          return;
        }
        await this.control.notify(`prompt set (${arg.length} chars). new messages use it.`);
        return;
      }

      default:
        await this.control.notify(`unknown command.\n\n${HELP}`);
    }
  }

  async shutdown(signal) {
    log(`${signal}, shutting down`);
    try {
      if (this.control) this.control.stop();
      if (this.telegram) this.telegram.stop();
      if (this.wa) await this.wa.close();
    } catch {
      // best effort

    }
    // 42 is the supervisor's "come back up" code (see .github/scripts/run-session.sh).
    // Anything else is a real stop, so a normal shutdown still ends the session.
    process.exit(signal === "restart" ? 42 : 0);
  }
}

async function main() {
  const app = new MillsWA();

  process.on("SIGINT", () => app.shutdown("SIGINT"));
  process.on("SIGTERM", () => app.shutdown("SIGTERM"));
  process.on("unhandledRejection", (err) => {
    log("unhandled rejection:", (err && err.message) || err);
  });

  try {
    await app.boot();
  } catch (err) {
    if (err.code === "NO_CREDENTIALS") {
      console.error(err.message);
      process.exit(1);
    }
    if (/409|Conflict/.test(String(err.message))) {
      console.error(
        "another control bot is already polling this telegram token.\n" +
          "stop the other copy before starting this one."
      );
      process.exit(1);
    }
    console.error("boot failed:", err.message);
    process.exit(1);
  }
}

main();
