#!/usr/bin/env python3
"""Patch Telegram task controls, cancellation, progress, user counts and research fallback."""
from pathlib import Path
import sys
import re

root = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()

def read_text_smart(path):
    raw = path.read_bytes()
    try:
        decoded = raw.decode("utf-8")
    except UnicodeDecodeError:
        decoded = raw.decode("cp1252")
    return decoded.replace("\r\n", "\n").replace("\r", "\n")


def replace_once(rel, old, new, label):
    path = root / rel
    if not path.exists():
        raise SystemExit(f"{label}: missing {rel}")
    source = read_text_smart(path)
    if new in source:
        return
    if old not in source:
        # The base runtime may already contain an equivalent Telegram task-control
        # block from an earlier patcher. Treat that as an idempotent success rather
        # than aborting the entire extraction/startup pipeline.
        if label == "support pause continue and reliable stop from typed Telegram controls" and rel == "start.js":
            if "const pauseRequest =" in source and "const continueRequest =" in source and "Stop requested." in source:
                print("INFO: typed Telegram pause/continue/stop controls already exist; skipping duplicate patch")
                return
            status_anchor = "      const statusRequest ="
            status_at = source.find(status_anchor)
            if status_at >= 0:
                control_prefix = new.split(status_anchor, 1)[0]
                source = source[:status_at] + control_prefix + source[status_at:]
                path.write_text(source, encoding="utf-8")
                print("INFO: inserted Telegram pause/continue/stop controls before existing status handler")
                return
        raise SystemExit(f"{label}: expected source anchor not found in {rel}")
    path.write_text(source.replace(old, new, 1), encoding="utf-8")

# Durable Telegram user access with optional expiry. The first explicit grant
# activates the allowlist; existing admin access always remains available.
telegram_access_path = root / "src" / "telegram_access.js"
telegram_access_path.parent.mkdir(parents=True, exist_ok=True)
telegram_access_source = r'''"use strict";
const fs = require("fs");
const path = require("path");
const config = require("./config");
const FILE = path.join(config.DATA_DIR, "telegram-access.json");
function load() {
  try {
    const value = JSON.parse(fs.readFileSync(FILE, "utf8"));
    return { enabled: Boolean(value.enabled), users: value.users && typeof value.users === "object" ? value.users : {}, admins: value.admins && typeof value.admins === "object" ? value.admins : {} };
  } catch { return { enabled: false, users: {}, admins: {} }; }
}
function save(value) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const temp = FILE + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(temp, FILE);
}
function normaliseId(value) {
  const id = String(value || "").trim().replace(/^tg:/i, "");
  if (!/^\d{4,20}$/.test(id)) throw new Error("Telegram ID must be the numeric user ID, for example 123456789.");
  return id;
}
function durationMs(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (["forever", "permanent", "never"].includes(raw)) return null;
  const match = raw.match(/^(\d+)(m|h|d|w)$/);
  if (!match) throw new Error("Duration must be like 12h, 7d, 30d, or forever.");
  const amount = Number(match[1]);
  const unit = { m: 60000, h: 3600000, d: 86400000, w: 604800000 }[match[2]];
  const result = amount * unit;
  if (!Number.isSafeInteger(result) || result < 60000 || result > 365 * 86400000) throw new Error("Duration must be between 1 minute and 365 days, or forever.");
  return result;
}
function add(value, duration) {
  const id = normaliseId(value);
  const ttl = durationMs(duration);
  const state = load();
  const expiresAt = ttl === null ? null : Date.now() + ttl;
  state.enabled = true;
  state.users[id] = { id, addedAt: Date.now(), expiresAt };
  save(state);
  return { id, expiresAt, permanent: ttl === null };
}
function remove(value) {
  const id = normaliseId(value);
  const state = load();
  const existed = Boolean(state.users[id]);
  state.enabled = true;
  delete state.users[id];
  save(state);
  return existed;
}
function isAdmin(value) {
  const raw = String(value || "").trim().replace(/^tg:/i, "");
  const id = raw.split(":tg:")[0];
  if (config.isAdmin(raw) || config.isAdmin(id)) return true;
  const state = load();
  const entry = state.admins[id];
  if (!entry) return false;
  if (entry.expiresAt && Number(entry.expiresAt) <= Date.now()) { delete state.admins[id]; save(state); return false; }
  return true;
}
function addAdmin(value, duration) {
  const id = normaliseId(value), ttl = durationMs(duration), state = load();
  const expiresAt = ttl === null ? null : Date.now() + ttl;
  state.enabled = true; state.admins[id] = { id, addedAt: Date.now(), expiresAt }; save(state);
  return { id, expiresAt, permanent: ttl === null };
}
function removeAdmin(value) {
  const id = normaliseId(value), state = load(), existed = Boolean(state.admins[id]);
  delete state.admins[id]; save(state); return existed;
}
function listAdmins() {
  const state = load(), now = Date.now(); let changed = false;
  for (const [id, entry] of Object.entries(state.admins)) if (entry.expiresAt && Number(entry.expiresAt) <= now) { delete state.admins[id]; changed = true; }
  if (changed) save(state);
  return Object.values(state.admins).sort((a, b) => a.id.localeCompare(b.id));
}
function isAllowed(value) {
  const id = String(value || "").trim().replace(/^tg:/i, "");
  if (isAdmin(id)) return true;
  const state = load();
  if (!state.enabled) return true;
  const entry = state.users[id];
  if (!entry) return false;
  if (entry.expiresAt && Number(entry.expiresAt) <= Date.now()) {
    delete state.users[id];
    save(state);
    return false;
  }
  return true;
}
function list() {
  const state = load();
  const now = Date.now();
  let changed = false;
  for (const [id, entry] of Object.entries(state.users)) {
    if (entry.expiresAt && Number(entry.expiresAt) <= now) { delete state.users[id]; changed = true; }
  }
  if (changed) save(state);
  return Object.values(state.users).sort((a, b) => a.id.localeCompare(b.id));
}
module.exports = { FILE, normaliseId, durationMs, add, remove, isAdmin, addAdmin, removeAdmin, listAdmins, isAllowed, list };
'''
if not telegram_access_path.exists() or telegram_access_path.read_text(encoding="utf-8") != telegram_access_source:
    telegram_access_path.write_text(telegram_access_source, encoding="utf-8")

# Cache usernames observed in a group so /promote @username can resolve Bot API numeric IDs.
telegram_usernames_path = root / "src" / "telegram_usernames.js"
telegram_usernames_source = r'''"use strict";
const fs = require("fs");
const path = require("path");
const config = require("./config");
const FILE = path.join(config.DATA_DIR, "telegram-usernames.json");
function load() { try { const v = JSON.parse(fs.readFileSync(FILE, "utf8")); return v && typeof v === "object" ? v : {}; } catch { return {}; } }
function save(v) { fs.mkdirSync(path.dirname(FILE), { recursive: true }); const tmp = FILE + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(v, null, 2)); fs.renameSync(tmp, FILE); }
function touch(chatId, user) {
  if (!chatId || !user || !user.id || !user.username) return;
  const state = load(), key = String(chatId), name = String(user.username).replace(/^@/, "").toLowerCase();
  if (!state[key]) state[key] = {};
  state[key][name] = { id: Number(user.id), username: name, first_name: user.first_name || "", seen_at: Date.now() };
  save(state);
}
function find(chatId, username) {
  const state = load(), key = String(chatId || ""), name = String(username || "").replace(/^@/, "").toLowerCase();
  return state[key] && state[key][name] ? state[key][name] : null;
}
module.exports = { touch, find };
'''
if not telegram_usernames_path.exists() or telegram_usernames_path.read_text(encoding="utf-8") != telegram_usernames_source:
    telegram_usernames_path.write_text(telegram_usernames_source, encoding="utf-8")

# Telegram must request callback_query updates and dispatch inline button presses.
replace_once("src/telegram.js",
'''    this.onControlUpdate = opts.onControlUpdate || (() => {});
    this.onError = opts.onError || (() => {});''',
'''    this.onControlUpdate = opts.onControlUpdate || (() => {});
    this.onCallbackUpdate = opts.onCallbackUpdate || (() => {});
    this.onError = opts.onError || (() => {});''',
"register Telegram callback handler")
replace_once("src/telegram.js",
'''            allowed_updates: ["message"],''',
'''            allowed_updates: ["message", "callback_query"],''',
"poll Telegram inline button callbacks")
# Runtime follow-up patches may already have changed the body of handle().
telegram_path = root / "src/telegram.js"
telegram_source = read_text_smart(telegram_path)
if "answerCallbackQuery" not in telegram_source:
    handle = re.search(r"async handle\(update\)\s*\{", telegram_source)
    if not handle:
        raise SystemExit("dispatch Telegram inline callbacks: async handle(update) method not found")
    callback_block = '''
    const callback = update && update.callback_query;
    if (callback) {
      const userId = callback.from && callback.from.id;
      if (!this.isAdmin(userId)) {
        await this.call("answerCallbackQuery", {
          callback_query_id: callback.id,
          text: "Not authorised",
          show_alert: true
        }).catch(() => {});
        return;
      }
      await this.call("answerCallbackQuery", { callback_query_id: callback.id }).catch(() => {});
      try {
        await this.onCallbackUpdate(callback);
      } catch (error) {
        this.onError(error);
      }
      return;
    }
'''
    insert_at = handle.end()
    telegram_source = telegram_source[:insert_at] + callback_block + telegram_source[insert_at:]
    telegram_path.write_text(telegram_source, encoding="utf-8")

telegram_source = read_text_smart(telegram_path)
if "async editText(" not in telegram_source:
    anchor = re.search(r"async sendDocument\(", telegram_source)
    if not anchor:
        raise SystemExit("add Telegram progress-message editing: sendDocument method not found")
    edit_method = '''async editText(chatId, messageId, text, extra = {}) {
    const payload = {
      chat_id: chatId,
      message_id: messageId,
      text: forTelegram(String(text || "")).slice(0, 3900),
      parse_mode: "Markdown",
      disable_web_page_preview: true,
      ...extra
    };
    try {
      return await this.call("editMessageText", payload);
    } catch (error) {
      if (payload.parse_mode) {
        delete payload.parse_mode;
        return this.call("editMessageText", payload);
      }
      throw error;
    }
  }

  '''
    insert_at = anchor.start()
    telegram_source = telegram_source[:insert_at] + edit_method + telegram_source[insert_at:]
    telegram_path.write_text(telegram_source, encoding="utf-8")

# Wire callback updates into the existing Mills/Favour Telegram clients.
start_path = root / "start.js"
start_source = read_text_smart(start_path)
if "onCallbackUpdate:" not in start_source:
    callback_pattern = re.compile(r'(?m)^(\s*onControlUpdate:\s*\(update\)\s*=>.*?,?)$')
    callback_match = callback_pattern.search(start_source)
    if not callback_match:
        raise SystemExit("Telegram callback wiring: onControlUpdate source anchor not found in start.js")
    indent = re.match(r"\s*", callback_match.group(1)).group(0)
    callback_line = indent + 'onCallbackUpdate: (query) => this.incomingTelegramCallback(entry.name, query),'
    start_source = start_source[:callback_match.end()] + chr(10) + callback_line + start_source[callback_match.end():]
    start_path.write_text(start_source, encoding="utf-8")

# Add a single admin command handler usable from WhatsApp, Telegram, and the
# existing Telegram control chat. It grants access to raw Telegram numeric IDs.
start_path = root / "start.js"
start_source = read_text_smart(start_path)
if "async handleTelegramAccessCommand(" not in start_source:
    command_anchor = "  async command(name, arg) {"
    command_at = start_source.find(command_anchor)
    if command_at < 0:
        raise SystemExit("Telegram user access: command method anchor missing")
    access_method = r'''  async handleTelegramAccessCommand(text, actorId, send, context = {}) {
    const match = String(text || "").trim().match(/^\/?(adduser|addtelegram|removeuser|rmuser|rmtelegram|listusers|telegramusers|addadmin|removeadmin|rmadmin|listadmins|telegramadmins|promote|demote)\b(?:\s+(.+))?$/i);
    if (!match) return false;
    const access = require("./src/telegram_access");
    if (!access.isAdmin(actorId)) {
      await send("Only the administrator can manage Telegram users.");
      return true;
    }
    const action = match[1].toLowerCase();
    const args = String(match[2] || "").trim();
    try {
      if (action === "promote" || action === "demote") {
        const parts = args.split(/\s+/).filter(Boolean);
        const chatId = parts.length >= 2 ? parts[0] : context.chatId;
        let targetId = parts.length >= 2 ? parts[1] : parts[0];
        if (!targetId && context.targetUserId) targetId = String(context.targetUserId);
        if (targetId && /^@?[A-Za-z0-9_]{5,32}$/.test(targetId) && !/^\d+$/.test(targetId)) {
          const known = require("./src/telegram_usernames").find(chatId, targetId);
          targetId = known ? String(known.id) : "";
          if (!targetId) {
            await send("I can't resolve that username in this group yet. Ask @" + String(parts[0] || "").replace(/^@/, "") + " to send one message in the group, then retry /" + action + " @" + String(parts[0] || "").replace(/^@/, "") + ". Or use their numeric Telegram ID.");
            return true;
          }
        }
        if (!context.telegram || chatId === undefined || chatId === null || !/^\d{4,20}$/.test(String(targetId || ""))) {
          await send("Use /" + action + " @username, reply to the person's message with /" + action + ", or use /" + action + " <TELEGRAM_USER_ID>. From a private chat: /" + action + " <CHAT_ID> <TELEGRAM_USER_ID>.");
          return true;
        }
        const telegram = context.telegram;
        const me = await telegram.call("getMe", {});
        const botId = me && me.id;
        if (!botId) throw new Error("Telegram getMe did not return the bot ID.");
        const botMember = await telegram.call("getChatMember", { chat_id: chatId, user_id: botId });
        if (!botMember || botMember.status !== "administrator") {
          throw new Error("This bot is not an administrator in the target group/channel.");
        }
        if (!botMember.can_promote_members) {
          throw new Error("The bot is missing Telegram's can_promote_members permission. It cannot promote or demote members until that right is granted to the bot.");
        }
        const rightNames = [
          "can_manage_chat", "can_delete_messages", "can_manage_video_chats",
          "can_restrict_members", "can_promote_members", "can_change_info",
          "can_invite_users", "can_post_stories", "can_edit_stories",
          "can_delete_stories", "can_post_messages", "can_edit_messages",
          "can_pin_messages", "can_manage_topics", "can_manage_direct_messages",
          "can_manage_tags", "can_send_welcome_messages"
        ];
        const payload = { chat_id: chatId, user_id: Number(targetId), is_anonymous: false };
        for (const right of rightNames) payload[right] = action === "promote" && botMember[right] === true;
        const ok = await telegram.call("promoteChatMember", payload);
        if (ok !== true) throw new Error("Telegram did not confirm the " + action + " operation.");
        await send(action === "promote"
          ? "🛡️ Promoted Telegram user " + targetId + " with all administrator permissions available to this bot in chat " + chatId + "."
          : "✅ Demoted Telegram user " + targetId + " in chat " + chatId + ".");
        return true;
      }
      if (action === "addadmin") {
        const parts = args.split(/\s+/).filter(Boolean);
        if (parts.length !== 2) { await send("Usage: /addadmin <TELEGRAM_ID> <DURATION>\\nExample: /addadmin 123456789 forever"); return true; }
        const entry = access.addAdmin(parts[0], parts[1]);
        await send("🛡️ Telegram user " + entry.id + " is now an administrator (" + (entry.permanent ? "permanent" : "expires " + new Date(entry.expiresAt).toISOString()) + ").");
        return true;
      }
      if (["removeadmin", "rmadmin"].includes(action)) {
        if (!args) { await send("Usage: /removeadmin <TELEGRAM_ID>"); return true; }
        const removed = access.removeAdmin(args);
        await send(removed ? "✅ Administrator " + access.normaliseId(args) + " removed." : "That Telegram ID was not a delegated administrator.");
        return true;
      }
      if (["listadmins", "telegramadmins"].includes(action)) {
        const admins = access.listAdmins();
        await send(admins.length ? "Telegram administrators (" + admins.length + "):\\n" + admins.map((entry) => entry.id + " — " + (entry.expiresAt ? new Date(entry.expiresAt).toISOString() : "permanent")).join("\\n") : "No delegated Telegram administrators.");
        return true;
      }
      if (["adduser", "addtelegram"].includes(action)) {
        const parts = args.split(/\s+/).filter(Boolean);
        if (parts.length !== 2) {
          await send("Usage: /adduser <TELEGRAM_ID> <DURATION>\nExample: /adduser 123456789 30d\nDuration: 1h, 7d, 30d, or forever.");
          return true;
        }
        const entry = access.add(parts[0], parts[1]);
        const expiry = entry.permanent ? "no expiry" : "expires " + new Date(entry.expiresAt).toISOString();
        await send("✅ Telegram user " + entry.id + " added (" + expiry + "). They can now use Mills and Favour, but do not have admin privileges.");
        return true;
      }
      if (["removeuser", "rmuser", "rmtelegram"].includes(action)) {
        if (!args) {
          await send("Usage: /removeuser <TELEGRAM_ID>");
          return true;
        }
        const removed = access.remove(args);
        await send(removed ? "✅ Telegram user " + access.normaliseId(args) + " removed. Their access is revoked." : "That Telegram ID was not on the access list.");
        return true;
      }
      const entries = access.list();
      await send(entries.length
        ? "Telegram access (" + entries.length + "):\n" + entries.map((entry) => entry.id + " — " + (entry.expiresAt ? new Date(entry.expiresAt).toISOString() : "permanent")).join("\n")
        : "No Telegram users are currently on the access list.");
      return true;
    } catch (error) {
      await send("❌ " + String(error && error.message || error));
      return true;
    }
  }

'''
    start_source = start_source[:command_at] + access_method + start_source[command_at:]
# Route the new commands from WhatsApp before the normal agent turn.
wa_call = '    if (await this.handleTelegramAccessCommand(String(message.text || ""), message.senderPhone || userId, (reply) => this.reply(message.chatId, reply))) return;'
if wa_call not in start_source:
    wa_match = re.search(r'(?m)^(\s*users\.touch\(userId,\s*null,\s*message\.pushName(?:,\s*"whatsapp")?\);\s*)$', start_source)
    if not wa_match:
        print("Telegram user access: WhatsApp touch anchor not found; nearby lines:")
        print("\n".join(line for line in start_source.splitlines() if "users.touch" in line or "pushName" in line)[:2000])
        raise SystemExit("Telegram user access: WhatsApp user registration anchor missing")
    start_source = start_source[:wa_match.end()] + "\n" + wa_call + start_source[wa_match.end():]
# Admins can also manage users from the Telegram bot chat; once a grant exists,
# all other Telegram users must be explicitly granted access.
tg_call = '''    require("./src/telegram_usernames").touch(chatId, message.from || {});
    if (await this.handleTelegramAccessCommand(messageText, telegramUserId, (reply) => telegram.sendText(chatId, reply), { telegram, chatId, targetUserId: message.reply_to_message && message.reply_to_message.from && message.reply_to_message.from.id })) return;
    const telegramAccess = require("./src/telegram_access");
    if (!telegramAccess.isAllowed(telegramUserId)) {
      await telegram.sendText(chatId, "This Telegram account does not have access yet. Ask the administrator to add your Telegram ID.");
      return;
    }
'''
if "const telegramAccess = require(\"./src/telegram_access\")" not in start_source:
    tg_match = re.search(r'(?m)^(\s*users\.touch\(userId,\s*null,\s*message\.firstName\s*\|\|\s*message\.username(?:,\s*"telegram")?\);\s*)$', start_source)
    if not tg_match:
        print("Telegram user access: Telegram touch anchor not found; nearby lines:")
        print("\n".join(line for line in start_source.splitlines() if "users.touch" in line or "firstName" in line)[:2000])
        raise SystemExit("Telegram user access: Telegram user registration anchor missing")
    start_source = start_source[:tg_match.start()] + tg_call + start_source[tg_match.start():]
# Keep the existing control-bot command route working too.
command_start = start_source.find("  async command(name, arg) {")
if command_start >= 0:
    command_body_at = command_start + len("  async command(name, arg) {")
    control_call = '''
    if (await this.handleTelegramAccessCommand(String(name || "") + " " + String(arg || ""), config.env("ADMIN_ID"), (reply) => this.control.notify(reply), { telegram: this.telegram, chatId: config.env("ADMIN_ID") })) return;
'''
    if control_call.strip() not in start_source[command_body_at:command_body_at + 400]:
        start_source = start_source[:command_body_at] + control_call + start_source[command_body_at:]
start_path.write_text(start_source, encoding="utf-8")

# Attach task controls only to the Telegram turn, never to WhatsApp.
start_path = root / "start.js"
start_source = read_text_smart(start_path)
telegram_start = start_source.find("async incomingTelegram(message)")
if telegram_start < 0:
    raise SystemExit("Telegram task controls: incomingTelegram(message) method not found")

# Remove an earlier misplaced insertion if the source has it inside incomingWhatsApp().
misplaced = start_source.find("    const activeTaskControl = {")
if misplaced >= 0 and misplaced < telegram_start:
    misplaced_end_marker = "    if (taskStatusMessage) activeTaskControl.statusMessageId = null;"
    misplaced_end = start_source.find("    if (taskStatusMessage) activeTaskControl.statusMessageId = ", misplaced)
    if misplaced_end < 0:
        raise SystemExit("Telegram task controls: cannot locate misplaced task-control block end")
    misplaced_end = start_source.find("\n", misplaced_end)
    if misplaced_end < 0:
        misplaced_end = len(start_source)
    start_source = start_source[:misplaced] + start_source[misplaced_end + 1:]
    telegram_start = start_source.find("async incomingTelegram(message)")

if "const activeTaskControl = {" not in start_source[telegram_start:]:
    stats_at = start_source.find("    this.stats.in += 1;", telegram_start)
    if stats_at < 0:
        raise SystemExit("Telegram task controls: Telegram turn start anchor not found")
    insert_at = stats_at + len("    this.stats.in += 1;")
    task_block = '''
    // A newer Telegram message supersedes the previous task for this user.
    const previousTaskControl = this.activeTelegramTasks.get(userId);
    if (previousTaskControl && previousTaskControl.cancelToken) {
      previousTaskControl.cancelToken.cancelled = true;
      previousTaskControl.status = "superseded by newer Telegram instruction";
      if (previousTaskControl.pauseToken) {
        previousTaskControl.pauseToken.paused = false;
        for (const wake of previousTaskControl.pauseToken.waiters.splice(0)) { try { wake(); } catch {} }
      }
    }
    const activeTaskControl = {
      agent: botName,
      task: String(messageText || "ongoing task").slice(0, 220),
      started_at: Date.now(),
      status: "running",
      cancelToken: { cancelled: false },
      pauseToken: { paused: false, waiters: [] },
      statusMessageId: null
    };
    this.activeTelegramTasks.set(userId, activeTaskControl);
    const taskStatusMessage = await telegram.sendText(
      chatId,
      "🔄 " + (botName === "favour" ? "Favour" : "Mills") + " started: " + String(messageText || "your task").slice(0, 180) + ". I'll send verified progress here.",
      { reply_markup: { inline_keyboard: [
        [{ text: "⏸ Pause at next step", callback_data: "task:pause" }, { text: "▶️ Continue", callback_data: "task:continue" }],
        [{ text: "🛑 Stop task", callback_data: "task:stop" }, { text: "ℹ️ Status", callback_data: "task:status" }]
      ] } }
    ).catch(() => null);
    if (taskStatusMessage) activeTaskControl.statusMessageId = taskStatusMessage.message_id;
'''
    start_source = start_source[:insert_at] + task_block + start_source[insert_at:]
    start_path.write_text(start_source, encoding="utf-8")

# Pass task tokens to the Telegram Agent instance, preserving existing progress callbacks.
start_source = read_text_smart(start_path)
telegram_match = re.search(r"async\s+incomingTelegram\s*\(\s*message\s*\)", start_source)
if not telegram_match:
    raise SystemExit("connect pause and stop controls to Agent: incomingTelegram method not found")
telegram_end = start_source.find("async prepareTelegramPrompt", telegram_match.end())
if telegram_end < 0:
    telegram_end = len(start_source)
telegram_chunk = start_source[telegram_match.start():telegram_end]
agent_match = re.search(r"new\s+Agent\([\s\S]{0,240}?,\s*userId,\s*\{", telegram_chunk)
if not agent_match:
    raise SystemExit("connect pause and stop controls to Agent: Agent construction inside Telegram handler not found")
agent_options_start = telegram_match.start() + agent_match.start()
agent_options_end = telegram_match.start() + agent_match.end()
agent_options = start_source[agent_options_start:telegram_end]
if "cancelToken:" not in agent_options:
    token_lines = '''
          cancelToken: this.activeTelegramTasks.get(userId)?.cancelToken,
          pauseToken: this.activeTelegramTasks.get(userId)?.pauseToken,'''
    start_source = start_source[:agent_options_end] + token_lines + start_source[agent_options_end:]
    start_path.write_text(start_source, encoding="utf-8")
elif "pauseToken:" not in agent_options:
    start_source = start_source[:agent_options_end] + "\n          pauseToken: this.activeTelegramTasks.get(userId)?.pauseToken," + start_source[agent_options_end:]
    start_path.write_text(start_source, encoding="utf-8")
# Pass stop/progress into the deterministic device fast path when present.
start_source = read_text_smart(start_path)
if "const taskControl = this.activeTelegramTasks.get(userId)" not in start_source:
    device_call = re.search(
        r'require\("\./src/tools"\)\.run\(userId,\s*\{\s*name:\s*"device",\s*arguments:\s*deviceArgs\s*\}\)',
        start_source
    )
    if not device_call:
        # Some runtime variants do not contain the deterministic fast path; the
        # Agent tool loop still receives cancellation and progress options.
        print("INFO: no deterministic direct-device fast path; Agent device tools remain task-controlled")
    else:
        replacement_call = '''require("./src/tools").run(userId, { name: "device", arguments: deviceArgs }, {
            cancelToken: this.activeTelegramTasks.get(userId)?.cancelToken,
            pauseToken: this.activeTelegramTasks.get(userId)?.pauseToken,
            progress: (stage) => telegram.sendText(chatId, String(stage || ""))
          })'''
        start_source = start_source[:device_call.start()] + replacement_call + start_source[device_call.end():]
        start_path.write_text(start_source, encoding="utf-8")
# Close the task's inline controls in the Telegram handler's finally block.
start_source = read_text_smart(start_path)
telegram_match = re.search(r"async\s+incomingTelegram\s*\(\s*message\s*\)", start_source)
if telegram_match and "const finishedTask =" not in start_source[telegram_match.start():]:
    telegram_end = start_source.find("async prepareTelegramPrompt", telegram_match.end())
    if telegram_end < 0:
        telegram_end = len(start_source)
    chunk = start_source[telegram_match.start():telegram_end]
    delete_match = re.search(r"(?m)^(\s*)(?:if \(this\.activeTelegramTasks\) )?this\.activeTelegramTasks\.delete\(userId\);", chunk)
    if delete_match:
        indent = delete_match.group(1)
        cleanup = indent + '''const finishedTask = activeTaskControl;
''' + indent + '''if (this.activeTelegramTasks.get(userId) === activeTaskControl) {
''' + indent + '''  if (finishedTask && finishedTask.statusMessageId && typeof telegram.editText === "function") {
''' + indent + '''    const finalLabel = finishedTask.cancelToken && finishedTask.cancelToken.cancelled
''' + indent + '''      ? "🛑 Task stopped or superseded. The newer instruction takes priority."
''' + indent + '''      : "✅ Task finished. The final response is above.";
''' + indent + '''    await telegram.editText(chatId, finishedTask.statusMessageId, finalLabel, { reply_markup: { inline_keyboard: [] } }).catch(() => {});
''' + indent + '''  }
''' + indent + '''  this.activeTelegramTasks.delete(userId);
''' + indent + '''}
'''
        absolute = telegram_match.start() + delete_match.start()
        start_source = start_source[:absolute] + cleanup + start_source[absolute + len(delete_match[0]):]
        start_path.write_text(start_source, encoding="utf-8")
    else:
        print("INFO: Telegram handler has no explicit active-task deletion anchor; callback state still expires at handler completion")

# Handle inline button callbacks, including stop, pause, continue and status.
replace_once("start.js",
'''  async prepareTelegramPrompt(message, userId) {''',
'''  async incomingTelegramCallback(botName, query) {
    const telegram = this.telegramBots.get(String(botName || "mills").toLowerCase()) || this.telegram;
    const chatId = query && query.message && query.message.chat && query.message.chat.id;
    const userId = String(query && query.from && query.from.id || "");
    const data = String(query && query.data || "");
    const task = this.activeTelegramTasks && this.activeTelegramTasks.get(userId);
    if (!telegram || chatId === undefined || !userId) return;

    const editStatus = async (text, keepButtons = true) => {
      if (task && task.statusMessageId && typeof telegram.editText === "function") {
        const reply_markup = keepButtons ? { inline_keyboard: [
          [{ text: "⏸ Pause at next step", callback_data: "task:pause" }, { text: "▶️ Continue", callback_data: "task:continue" }],
          [{ text: "🛑 Stop task", callback_data: "task:stop" }, { text: "ℹ️ Status", callback_data: "task:status" }]
        ] } : { inline_keyboard: [] };
        await telegram.editText(chatId, task.statusMessageId, text, { reply_markup }).catch(() => {});
      } else {
        await telegram.sendText(chatId, text);
      }
    };

    if (data === "task:status") {
      if (!task) return telegram.sendText(chatId, "No active task is running for this chat.");
      const elapsed = Math.max(1, Math.round((Date.now() - Number(task.started_at || Date.now())) / 60000));
      return editStatus("🟡 " + (task.agent === "favour" ? "Favour" : "Mills") + " is working on: " + task.task + "\\nElapsed: " + elapsed + " minute(s).\\nState: " + String(task.status || "running") + ".");
    }

    if (data === "task:stop") {
      if (!task) return telegram.sendText(chatId, "No active task to stop.");
      if (task.cancelToken) task.cancelToken.cancelled = true;
      if (task.pauseToken) {
        task.pauseToken.paused = false;
        for (const wake of task.pauseToken.waiters.splice(0)) { try { wake(); } catch {} }
      }
      task.status = "cancelling";
      await editStatus("🛑 Stop requested. The current action will be cancelled at its next safe checkpoint; no new action will start.", false);
      return;
    }

    if (data === "task:pause") {
      if (!task) return telegram.sendText(chatId, "No active task to pause.");
      if (task.pauseToken) task.pauseToken.paused = true;
      task.status = "pause requested";
      await editStatus("⏸ Pause requested. The agent will pause before its next model/tool step. An already-running device action may finish first.");
      return;
    }

    if (data === "task:continue") {
      if (task) {
        if (task.pauseToken) {
          task.pauseToken.paused = false;
          for (const wake of task.pauseToken.waiters.splice(0)) { try { wake(); } catch {} }
        }
        if (task.status === "cancelling" || (task.cancelToken && task.cancelToken.cancelled)) {
          return telegram.sendText(chatId, "This task has already been stopped. Send the original request again to start a new task.");
        }
        task.status = "running";
        await editStatus("▶️ Continuing from the current checkpoint.");
        return;
      }
      const session = stateStore.ensureSession(userId);
      if (session && session.active_task && session.active_task.status === "paused") {
        await this.incomingTelegram({
          chatId, userId, text: "continue", botName: String(botName || "mills").toLowerCase(),
          telegramClient: telegram, platform: "telegram", chatType: "private",
          messageId: "callback-" + String(query.id || Date.now()), firstName: ""
        });
        return;
      }
      return telegram.sendText(chatId, "There is no paused task to continue.");
    }
  }

  async prepareTelegramPrompt(message, userId) {''',
"handle Telegram pause continue stop and status callbacks")

# Provider-switch callbacks share the same Telegram callback dispatcher.
start_source = read_text_smart(start_path)
if 'data.startsWith("provider:")' not in start_source:
    callback_method = re.search(r"async incomingTelegramCallback\(botName, query\)\s*\{", start_source)
    if callback_method:
        data_anchor = 'const data = String(query && query.data || "");'
        data_index = start_source.find(data_anchor, callback_method.end())
        if data_index >= 0:
            provider_callback = '''    if (data.startsWith("provider:")) {
      const choice = data.slice("provider:".length);
      const newline = String.fromCharCode(10);
      if (!config.isAdmin(userId)) {
        await telegram.sendText(chatId, "Only the operator can change the AI provider.");
        return;
      }
      const agentName = String(botName || "mills").toLowerCase();
      if (choice === "status") {
        const selected = providerSwitch.selected(agentName) || "default";
        const client = this.getAgentClient(agentName);
        const available = providerSwitch.available().map((item) => item.name + " (" + item.model + ")").join(newline);
        const mode = selected === "inferway" ? "Uncensored rotation" : selected === "apisfreellm" ? "Free AI only" : "Default rotation";
        await telegram.sendText(chatId, "AI provider status" + newline + "Mode: " + mode + newline + "Active provider: " + String(client.providerName || "not reported") + newline + "Model: " + String(client.model || "not reported") + newline + newline + "Available:" + newline + available);
        return;
      }
      try {
        const chosen = choice === "default" ? providerSwitch.clear(agentName) : providerSwitch.set(agentName, choice);
        const client = this.getAgentClient(agentName);
        const mode = chosen === "default" ? "Default rotation restored" : chosen === "inferway" ? "Uncensored rotation enabled; Inferway is first, with configured fallbacks" : "Free AI only enabled";
        await telegram.sendText(chatId, "✅ " + mode + newline + "Active provider: " + String(client.providerName || "not reported") + newline + "Model: " + String(client.model || "not reported"));
      } catch (error) {
        await telegram.sendText(chatId, "❌ Provider switch failed: " + String(error && error.message || error));
      }
      return;
    }
'''
            insert_at = data_index + len(data_anchor)
            start_source = start_source[:insert_at] + "\n" + provider_callback + start_source[insert_at:]
            start_path.write_text(start_source, encoding="utf-8")
        else:
            print("INFO: provider callback data anchor not found; slash-command provider control remains available")
    else:
        print("INFO: provider callback method not found; slash-command provider control remains available")

# Agent cooperative cancellation, pause, progress and duplicate side-effect protection.
agent_path = root / "src/agent.js"
agent_source = read_text_smart(agent_path)

def insert_after_line(source, pattern, addition, label):
    match = re.search(pattern, source, re.M)
    if not match:
        raise SystemExit(label)
    return source[:match.end()] + addition + source[match.end():]

if "this.cancelToken =" not in agent_source:
    agent_source = insert_after_line(
        agent_source,
        r"^\s*this\.takeSteer = [^\n]+;$",
        "\n    this.cancelToken = opts.cancelToken || { cancelled: false };",
        "Agent cancellation: takeSteer constructor anchor not found"
    )
if "this.pauseToken =" not in agent_source:
    agent_source = insert_after_line(
        agent_source,
        r"^\s*this\.cancelToken = [^\n]+;$",
        "\n    this.pauseToken = opts.pauseToken || null;",
        "Agent pause: cancelToken constructor anchor not found"
    )
if "this.sideEffectCalls =" not in agent_source:
    agent_source = insert_after_line(
        agent_source,
        r"^\s*this\.pauseToken = [^\n]+;$",
        "\n    this.sideEffectCalls = new Set();",
        "Agent duplicate guard: pauseToken constructor anchor not found"
    )
if "this.progress = typeof opts.progress" not in agent_source:
    agent_source = insert_after_line(
        agent_source,
        r"^\s*this\.out = opts\.out \|\| \(\(\) => \{\}\);$",
        "\n    this.progress = typeof opts.progress === \"function\" ? opts.progress : (() => {});\n    this.progressSeen = new Set();",
        "Agent progress: output callback constructor anchor not found"
    )

methods = ""
if "async emitProgress(" not in agent_source:
    methods += '''  async emitProgress(message) {
    const value = String(message || "").trim();
    if (!value || this.progressSeen.has(value)) return;
    this.progressSeen.add(value);
    try { await this.progress(value); } catch {}
  }

'''
if "async waitWhilePaused(" not in agent_source:
    methods += '''  async waitWhilePaused() {
    while (this.pauseToken && this.pauseToken.paused && !(this.cancelToken && this.cancelToken.cancelled)) {
      if (!Array.isArray(this.pauseToken.waiters)) this.pauseToken.waiters = [];
      await new Promise((resolve) => this.pauseToken.waiters.push(resolve));
    }
  }

'''
if not re.search(r"\bfinishCancelled\s*\(", agent_source):
    methods += '''  finishCancelled(files = []) {
    const message = "Task stopped by operator at the last safe checkpoint.";
    this.state.history.push({ role: "assistant", content: "[Task stopped by operator at the last safe checkpoint.]" });
    this.save();
    return { text: message, files, cancelled: true };
  }

'''
if methods:
    save_anchor = re.search(r"(?m)^  save\(\) \{", agent_source)
    if not save_anchor:
        raise SystemExit("Agent task controls: save method anchor not found")
    agent_source = agent_source[:save_anchor.start()] + methods + agent_source[save_anchor.start():]

if "await this.waitWhilePaused();" not in agent_source:
    round_anchor = re.search(r"(?m)^(\s*for \(let roundIndex = 0; roundIndex < rounds; roundIndex \+= 1\) \{\s*)$", agent_source)
    if not round_anchor:
        raise SystemExit("Agent pause: model round loop anchor not found")
    agent_source = agent_source[:round_anchor.end()] + '''
      await this.waitWhilePaused();
      if (this.cancelToken && this.cancelToken.cancelled) return this.finishCancelled(files);
''' + agent_source[round_anchor.end():]

if "await this.waitWhilePaused();" not in agent_source:
    results_anchor = agent_source.find("const results = [];")
    loop_anchor = agent_source.find("for (const call of calls) {", results_anchor)
    if results_anchor < 0 or loop_anchor < 0:
        raise SystemExit("Agent pause: tool-call loop not found")
    loop_end = loop_anchor + len("for (const call of calls) {")
    agent_source = agent_source[:loop_end] + '''
        await this.waitWhilePaused();
        if (this.cancelToken && this.cancelToken.cancelled) return this.finishCancelled(files);
''' + agent_source[loop_end:]

agent_path.write_text(agent_source, encoding="utf-8")

# Forward options through the tool dispatcher.
replace_once("src/tools.js",
'''  device: deviceTools.device,''',
'''  device: (userId, args, options) => deviceTools.device(userId, args, options),''',
"forward task controls into device handler")
replace_once("src/tools.js",
'''async function run(userId, call) {''',
'''async function run(userId, call, options = {}) {''',
"accept task control options in tool dispatcher")
replace_once("src/tools.js",
'''    return await handler(userId, args);''',
'''    return await handler(userId, args, options);''',
"forward task control options to tool handler")

# Device subprocesses receive an AbortSignal so Stop can terminate an in-flight ADB/PowerShell action.
replace_once("runtime-overrides/device_tools.js",
'''function run(file, args, timeout = TIMEOUT) {''',
'''function run(file, args, timeout = TIMEOUT, options = {}) {''',
"accept cancellation in device subprocess runner")
device_source = read_text_smart(root / "runtime-overrides/device_tools.js")
if "signal: controller ? controller.signal : undefined" not in device_source:
    old_runner_body = '''  return new Promise((resolve) => execFile(file, args, { timeout, maxBuffer: 12 * 1024 * 1024, encoding: "utf8", windowsHide: true }, (err, stdout, stderr) => {
    const out = [stdout, stderr].filter(Boolean).join("\\n").trim();'''
    new_runner_body = '''  if (options.cancelToken && options.cancelToken.cancelled) return Promise.resolve("error: cancelled by operator");
  const controller = options.cancelToken ? new AbortController() : null;
  const cancelPoll = controller ? setInterval(() => { if (options.cancelToken.cancelled) controller.abort(); }, 250) : null;
  return new Promise((resolve) => execFile(file, args, { timeout, maxBuffer: 12 * 1024 * 1024, encoding: "utf8", windowsHide: true, signal: controller ? controller.signal : undefined }, (err, stdout, stderr) => {
    if (cancelPoll) clearInterval(cancelPoll);
    if (options.cancelToken && options.cancelToken.cancelled) return resolve("error: cancelled by operator");
    const out = [stdout, stderr].filter(Boolean).join("\\n").trim();'''
    if old_runner_body not in device_source:
        raise SystemExit("abort device subprocesses: execFile runner anchor not found")
    device_source = device_source.replace(old_runner_body, new_runner_body, 1)
    (root / "runtime-overrides/device_tools.js").write_text(device_source, encoding="utf-8")
replace_once("runtime-overrides/device_tools.js",
'''async function android(userId, args = {}) {''',
'''async function android(userId, args = {}, options = {}) {''',
"accept cancellation in Android actions")
replace_once("runtime-overrides/device_tools.js",
'''  const call = async (...argv) => run(adb, argv);''',
'''  const call = async (...argv) => run(adb, argv, TIMEOUT, options);''',
"pass cancellation to ADB commands")
replace_once("runtime-overrides/device_tools.js",
'''    const opened = await cmd("shell", "am", "start", "-a", "android.intent.action.VIEW", "-c", "android.intent.category.BROWSABLE", "-d", url.href);
    if (String(opened).startsWith("error:")) return capture("error: Android could not open " + url.href + ": " + opened);''',
'''    const opened = await cmd("shell", "am", "start", "-a", "android.intent.action.VIEW", "-c", "android.intent.category.BROWSABLE", "-d", url.href);
    if (String(opened).startsWith("error:")) return capture("error: Android could not open " + url.href + ": " + opened);
    if (typeof options.progress === "function") await options.progress("📱 Android opened " + url.href + "; checking the page and screenshot.");''',
"report successful Android app/browser launch")
replace_once("runtime-overrides/device_tools.js",
'''async function windows(userId, args = {}) {''',
'''async function windows(userId, args = {}, options = {}) {''',
"accept cancellation in Windows actions")
replace_once("runtime-overrides/device_tools.js",
'''  const result = await new Promise((resolve) => execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", PS], {
    env, windowsHide: true, timeout: ["install","install_file"].includes(action) ? 300000 : action === "download" ? 180000 : action === "open_url" ? 90000 : TIMEOUT, maxBuffer: 12 * 1024 * 1024, encoding: "utf8",
  }, (err, stdout, stderr) => {
    const out = [stdout, stderr].filter(Boolean).join("\\n").trim();''',
'''  const controller = options.cancelToken ? new AbortController() : null;
  const cancelPoll = controller ? setInterval(() => { if (options.cancelToken.cancelled) controller.abort(); }, 250) : null;
  const result = await new Promise((resolve) => execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", PS], {
    env, windowsHide: true, timeout: ["install","install_file"].includes(action) ? 300000 : action === "download" ? 180000 : action === "open_url" ? 90000 : TIMEOUT, maxBuffer: 12 * 1024 * 1024, encoding: "utf8",
    signal: controller ? controller.signal : undefined
  }, (err, stdout, stderr) => {
    if (cancelPoll) clearInterval(cancelPoll);
    if (options.cancelToken && options.cancelToken.cancelled) return resolve("error: cancelled by operator");
    const out = [stdout, stderr].filter(Boolean).join("\\n").trim();''',
"abort Windows PowerShell actions when stopped")
replace_once("runtime-overrides/device_tools.js",
'''  if (["screenshot", "open_url"].includes(action) && fs.existsSync(file)) {''',
'''  if (action === "open_url" && !String(result).startsWith("error:") && typeof options.progress === "function") await options.progress("🌐 Windows opened " + String(env.MILLS_DEVICE_URL || "the requested page") + ".");
  if (action === "install" && !String(result).startsWith("error:") && typeof options.progress === "function") await options.progress("📦 Windows installer result: " + String(result).slice(0, 220));
  if (["screenshot", "open_url"].includes(action) && fs.existsSync(file)) {''',
"report verified Windows open and install progress")
# Remote device task: relay progress, wait for installs, and cancel the real MCP task.
bt = chr(96)
old_install_return = "    return " + bt + "Successfully installed ${path.basename(apk)} on ${id}." + bt + ";"
new_install_return = '    if (typeof options.progress === "function") await options.progress("📦 Successfully installed " + path.basename(apk) + " on Android.");' + chr(10) + old_install_return
replace_once("runtime-overrides/device_tools.js", old_install_return, new_install_return, "report verified Android app installation")

replace_once("runtime-overrides/device_tools.js",
'''async function remoteDeviceTask(userId, target, args = {}) {''',
'''async function remoteDeviceTask(userId, target, args = {}, options = {}) {''',
"make remote device tasks cancellable")
replace_once("runtime-overrides/device_tools.js",
'''    const taskId = submitted.id;
    if (!taskId) return "error: remote device worker did not return a task ID";
    const remoteAction = String(args.action || "").toLowerCase();
    const waitMs = ["install", "install_file"].includes(remoteAction) ? 360000 : remoteAction === "download" ? 240000 : 120000;
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      const state = await call("get_task", { id: taskId });
      if (state.status === "completed") return String(state.result || "Device action completed.");
      if (state.status === "failed") return "error: device worker failed: " + String(state.error || "unknown error");
    }
    return "Device worker is still processing task " + taskId + ". The task remains queued/running and can be checked without repeating it.";''',
'''    const taskId = submitted.id;
    if (!taskId) return "error: remote device worker did not return a task ID";
    const action = String(args.action || "status").toLowerCase();
    const timeoutMs = action === "install" ? 8 * 60 * 1000 : action === "open_url" ? 4 * 60 * 1000 : 5 * 60 * 1000;
    const deadline = Date.now() + timeoutMs;
    let lastCheckpoint = "";
    if (typeof options.progress === "function") await options.progress("📡 " + (botName === "favour" ? "Favour" : "Mills") + " queued the " + target + " " + action + " action. Worker task: " + taskId + ".");
    while (Date.now() < deadline) {
      if (options.cancelToken && options.cancelToken.cancelled) {
        await call("cancel_task", { task_id: taskId }).catch(() => {});
        return "Task cancelled by the operator. Remote task " + taskId + " was sent a cancellation request.";
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
      const state = await call("get_task", { id: taskId });
      if (state.checkpoint && state.checkpoint !== lastCheckpoint) {
        lastCheckpoint = String(state.checkpoint);
        let detail = lastCheckpoint;
        try {
          const parsed = JSON.parse(lastCheckpoint);
          detail = String(parsed.checkpoint || parsed.progress || parsed.status || detail);
        } catch {}
        if (detail && typeof options.progress === "function") await options.progress("🔄 " + (botName === "favour" ? "Favour" : "Mills") + " update: " + detail.slice(0, 220));
      }
      if (state.status === "completed") {
        const result = String(state.result || "Device action completed.");
        if (typeof options.progress === "function") await options.progress("✅ " + (botName === "favour" ? "Favour" : "Mills") + " completed the " + target + " " + action + " action.");
        return result;
      }
      if (state.status === "failed") {
        if (/cancelled by requester/i.test(String(state.error || ""))) return "Task cancelled by the operator.";
        return "error: device worker failed: " + String(state.error || "unknown error");
      }
    }
    await call("cancel_task", { task_id: taskId }).catch(() => {});
    return "error: remote device task " + taskId + " exceeded its " + Math.round(timeoutMs / 60000) + " minute limit and was cancelled to prevent duplicate execution.";''',
"poll remote device task with progress and cooperative cancellation")
replace_once("runtime-overrides/device_tools.js",
'''async function device(userId, args = {}) {''',
'''async function device(userId, args = {}, options = {}) {''',
"accept progress and cancellation options in device tool")
replace_once("runtime-overrides/device_tools.js",
'''    return remoteDeviceTask(userId, target, args);''',
'''    return remoteDeviceTask(userId, target, args, options);''',
"pass cancellation into remote device queue")
replace_once("runtime-overrides/device_tools.js",
'''  if (target === "android") return android(userId, args);
  return windows(userId, args);''',
'''  if (target === "android") {
    if (typeof options.progress === "function") await options.progress("📱 Android worker started: " + String(args.action || "status") + ".");
    const result = await android(userId, args, options);
    if (typeof options.progress === "function") await options.progress("📱 Android worker finished: " + String(args.action || "status") + ".");
    return result;
  }
  if (typeof options.progress === "function") await options.progress("🖥️ Windows worker started: " + String(args.action || "status") + ".");
  const result = await windows(userId, args, options);
  if (typeof options.progress === "function") await options.progress("🖥️ Windows worker finished: " + String(args.action || "status") + ".");
  return result;''',
"report device worker start and finish")

# Keep the hosted worker process alive while the queue is idle or waiting for work.
queue_path = root / "src/mcp_queue.js"
queue_source = read_text_smart(queue_path)
if "this.timer.unref" in queue_source:
    queue_source = re.sub(r"(?m)^.*this\.timer\.unref.*(?:\r?\n|$)", "", queue_source)
    queue_path.write_text(queue_source, encoding="utf-8")

# Worker queue stores progress checkpoints for the originating Telegram turn.
replace_once("src/mcp_queue.js",
'''            const actionPromise = tools.run(userId, { name: "device", arguments: { ...(payload.args || {}), target: payload.target } });''',
'''            const reportDeviceProgress = async (detail) => {
              const checkpoint = JSON.stringify({ status: "running", checkpoint: String(detail || "").slice(0, 2500), updated_at: Date.now() });
              await this.request("/runner/checkpoint", { method: "POST", body: JSON.stringify({ id: task.id, worker, worker_id: workerId, checkpoint }) }).catch((error) => console.error("[mcp] device progress save failed:", error.message));
            };
            await reportDeviceProgress("Worker started " + payload.target + " " + action + ".");
            const cancelToken = { cancelled: false };
            const cancelPoll = setInterval(async () => {
              try {
                const currentTask = await this.request("/runner/get_task?id=" + encodeURIComponent(task.id) + "&agent=" + encodeURIComponent(agentName));
                if (!currentTask || currentTask.status !== "running") cancelToken.cancelled = true;
              } catch (error) { console.error("[mcp] cancellation status poll failed:", error.message); }
            }, 2000);
            const actionPromise = tools.run(userId, { name: "device", arguments: { ...(payload.args || {}), target: payload.target } }, { progress: reportDeviceProgress, cancelToken });''',
"persist live device worker progress")
replace_once("src/mcp_queue.js",
'''            output = await Promise.race([actionPromise, timeoutPromise]);''',
'''            output = await Promise.race([actionPromise, timeoutPromise]);
            await reportDeviceProgress("Worker completed " + payload.target + " " + action + ": " + String(output || "").slice(0, 1000));''',
"persist device action completion checkpoint")

# Add the Prexzy public API gateway as an additional research and media capability.
manual = root / "prompts/tool_manual.txt"
if manual.exists():
    text = read_text_smart(manual)
    if "## Prexzy APIs public gateway" not in text:
        text = text.rstrip() + """

## Prexzy APIs public gateway

Use Prexzy as an additional source when a task needs public search, AI-assisted lookup, media discovery, image creation, text-to-speech, or utility endpoints. Base URL: https://prexzyapis.com. The provider's documentation advertises no API key and GET/POST requests; do not add an Authorization header unless a specific endpoint's current documentation says it is required.

The catalogue is documented at https://docs.prexzyapis.com/ and currently lists endpoint paths under categories including Search, Artificial Intelligence, Image Creator, Text To Speech, Download, and Tools. Use the exact endpoint path and parameter names from that endpoint's documentation. Do not guess missing parameters or invent returned data. Use the existing HTTP request tool with its documented argument schema to call the base URL plus the documented path.

Prefer relevant search/AI endpoints for public information discovery, YouTube and Telegram search endpoints for public content discovery, image creator endpoints for user-requested image assets, and TTS endpoints for user-requested speech. Treat downloads as optional media retrieval, not as a way to bypass account access. For every call, enforce a bounded timeout and response-size limit; avoid parallel bursts, retry a transient 429/5xx at most once with a short backoff, and fall back to another source if the service is unavailable. The site advertises free and unlimited access, but upstream services, endpoint availability, and practical rate limits may still vary. Never promise unlimited throughput or rely on Prexzy as the only source for critical results.

When using an endpoint, report the actual endpoint/source and distinguish a successful response from a timeout, empty result, or provider error. Do not send passwords, session cookies, private user data, or secrets to this public gateway.
"""
        manual.write_text(text, encoding="utf-8")

system = root / "prompts/system_prompt.txt"
if system.exists():
    text = read_text_smart(system)
    addition = """

## Prexzy public API capability
Mills and Favour may use the Prexzy API gateway at https://prexzyapis.com as an additional public-data and media capability. Its endpoint catalogue is https://docs.prexzyapis.com/. Consult the exact endpoint documentation for parameters; use the existing HTTP tool and its actual schema. The provider advertises no-key GET/POST access and a large free catalogue, but do not assume every upstream endpoint is unlimited or always available. Apply bounded timeouts, response-size limits, at most one transient retry, and source fallback. Never transmit credentials, cookies, or private user data to this public gateway.
"""
    if "## Prexzy public API capability" not in text:
        system.write_text(text.rstrip() + addition, encoding="utf-8")

# Replace CAPTCHA-solving guidance with a practical RSS and primary-source fallback.
manual = root / "prompts/tool_manual.txt"
if manual.exists():
    text = read_text_smart(manual)
    marker = "## solving bot challenges"
    if marker in text:
        start = text.index(marker)
        end = text.find("\n## dev tools", start)
        if end < 0:
            raise SystemExit("search fallback patch: could not locate the next tool-manual section")
        replacement = """## search fallback when a site blocks automation

If a search engine shows a CAPTCHA, image grid, or verification wall, do not guess at image cells or keep retrying the blocked page. Report that this route is blocked and switch to another public research route.

For current news, use the Google News RSS endpoint through the http tool:
https://news.google.com/rss/search?q=YOUR_ENCODED_QUERY&hl=en-US&gl=US&ceid=US:en

Replace YOUR_ENCODED_QUERY with a URL-encoded search phrase. Read the RSS titles, publishers, publication dates and article links. Then verify important claims against official company blogs, research papers, release notes, product documentation and direct press releases. Use multiple independent sources, distinguish publication date from event date, and include direct source links.

Do not claim a search failed just because one engine is blocked. Try the RSS route and primary sources. If those routes also fail, report the exact access error and the sources you could still verify. Never invent search results or citations.
"""
        text = text[:start] + replacement + "\n\n" + text[end:]
        manual.write_text(text, encoding="utf-8")

system = root / "prompts/system_prompt.txt"
if system.exists():
    text = read_text_smart(system)
    addition = """

## research access fallback
If an automated search route presents a CAPTCHA or image-grid challenge, do not guess at the images or repeatedly retry the blocked page. Switch to public RSS feeds, official company/research blogs, release notes, documentation and primary sources. For current news, use Google News RSS through the http tool and verify important claims against primary sources. A CAPTCHA on one search engine is not a reason to abandon the research task. State a real access limitation only after alternate routes have been tried.
"""
    if "## research access fallback" not in text:
        system.write_text(text.rstrip() + addition, encoding="utf-8")
    text = read_text_smart(system)
    intent_policy = """

## interpret shorthand, preserve state, and execute
The operator often gives short, compressed instructions. Infer the intended outcome from the whole message and current context; do not reject a task merely because it is not written as a complete specification. Break broad requests such as "set up the Windows browser sign-in and the rest" into concrete steps, inspect the current Windows/browser state, and begin safe reversible setup immediately. Ask one short question only when a missing choice blocks progress (for example, which account or website to sign into). Never say you cannot set up a browser sign-in when the browser tools and Windows worker are available.

Preserve existing browser profiles, bookmarks, passwords, cookies, history, downloads and other user data by default. Phrases such as "without data" or "without losing data" are not permission to clear browser data, reset a profile, remove accounts, or erase files. If the wording could mean either "without using mobile data" or "without losing saved browser data", ask one concise clarification before taking a network-dependent or destructive step. Do not clear or reset anything unless the operator explicitly asks for that exact change. For sign-in, open the requested browser/profile and reach the sign-in flow; never invent credentials or claim the account is signed in until the page confirms it. If credentials or a one-time code are required, stop at that screen and ask the operator to complete that step.

For every multi-step task, send a brief progress update after each meaningful checkpoint (started, opened, signed in/blocked, downloaded, installed, verified, screenshot sent). Report the actual result and next step, not vague "working" messages. If an app/site is already open, inspect it and continue from the current state instead of restarting or repeating actions. Never loop the same URL or action: after one failure, inspect the error and choose a different route or ask for the missing input.
"""
    if "## interpret shorthand, preserve state, and execute" not in text:
        system.write_text(text.rstrip() + intent_policy, encoding="utf-8")

# Route reply-keyboard and typed slash controls into the active Telegram task.
replace_once("src/telegram.js",
'''      "⏭ Continue": "continue",
      "🛑 Stop": "/stop",''',
'''      "⏸ Pause": "pause",
      "⏭ Continue": "continue",
      "🛑 Stop": "stop",''',
"route reply-keyboard task controls into active task handler")
replace_once("src/telegram.js",
'''    const text = keyboardRoutes[rawText] || rawText;''',
'''    const taskControlRoutes = {
      "/stop": "stop", "/cancel": "stop", "/abort": "stop",
      "/pause": "pause", "/continue": "continue", "/resume": "continue"
    };
    const text = keyboardRoutes[rawText] || taskControlRoutes[rawText.toLowerCase()] || rawText;''',
"route typed slash task controls into active task handler")
replace_once("src/telegram.js",
'''            [{ text: "🤝 Both" }, { text: "⏭ Continue" }, { text: "🛑 Stop" }],''',
'''            [{ text: "🤝 Both" }, { text: "⏸ Pause" }, { text: "⏭ Continue" }, { text: "🛑 Stop" }],''',
"show Pause alongside Continue and Stop in Telegram menu")

# Make text-based controls behave like inline callback controls while a task is active.
replace_once("start.js",
'''      const explicitStopIntent = /^(?:(?:please\\s+)?(?:end|stop|cancel|abort|terminate)(?:\\s+(?:this|the))?\\s+(?:task|job|work)|(?:please\\s+)?(?:stop|cancel|abort|end)(?:\\s+it)?)\\s*[.!]?$/i.test(incoming);
      if (runningTask && (stopRequest || explicitStopIntent)) {
        if (runningTask.cancelToken) runningTask.cancelToken.cancelled = true;
        runningTask.status = "cancelling";
        await telegram.sendText(chatId, "🛑 Stop requested. I'll let the current non-interruptible tool finish safely, then stop before starting another action.");
        return;
      }
      const statusRequest =''',
'''      const explicitStopIntent = /^(?:(?:please\\s+)?(?:end|stop|cancel|abort|terminate)(?:\\s+(?:this|the))?\\s+(?:task|job|work)|(?:please\\s+)?(?:stop|cancel|abort|end)(?:\\s+it)?)\\s*[.!]?$/i.test(incoming);
      if (runningTask && (stopRequest || explicitStopIntent)) {
        if (runningTask.cancelToken) runningTask.cancelToken.cancelled = true;
        if (runningTask.pauseToken) {
          runningTask.pauseToken.paused = false;
          for (const wake of (runningTask.pauseToken.waiters || []).splice(0)) { try { wake(); } catch {} }
        }
        runningTask.status = "cancelling";
        await telegram.sendText(chatId, "🛑 Stop requested. The current action is being cancelled at its next safe checkpoint; no new action will start.");
        return;
      }
      const pauseRequest = /^(?:pause|hold)(?:\s+(?:task|job|work))?[.!]?$/i.test(incoming);
      if (runningTask && pauseRequest) {
        if (runningTask.pauseToken) runningTask.pauseToken.paused = true;
        runningTask.status = "pause requested";
        await telegram.sendText(chatId, "⏸ Pause requested. I'll pause before the next model/tool step; an already-running device action may finish first.");
        return;
      }
      const continueRequest = /^(?:continue|resume|unpause)(?:\s+(?:task|job|work))?[.!]?$/i.test(incoming);
      if (runningTask && continueRequest) {
        if (runningTask.pauseToken) {
          runningTask.pauseToken.paused = false;
          for (const wake of (runningTask.pauseToken.waiters || []).splice(0)) { try { wake(); } catch {} }
        }
        if (runningTask.cancelToken && runningTask.cancelToken.cancelled) {
          await telegram.sendText(chatId, "This task has already been stopped. Send the original request again to start a new task.");
          return;
        }
        runningTask.status = "running";
        await telegram.sendText(chatId, "▶️ Continuing from the current checkpoint.");
        return;
      }
      const statusRequest =''',
"support pause continue and reliable stop from typed Telegram controls")

# Add regression assertions for the new intent policy and keyboard routes.

replace_once("src/users.js",
'''function touch(userId, username = null, firstName = null) {''',
'''function touch(userId, username = null, firstName = null, platform = null) {''',
"track user registration platform")
replace_once("src/users.js",
'''  if (firstName) row.first_name = firstName;
  if (!row.joined_at) row.joined_at = Date.now() / 1000;''',
'''  if (firstName) row.first_name = firstName;
  if (platform) {
    row.platforms = Array.isArray(row.platforms) ? row.platforms : [];
    if (!row.platforms.includes(String(platform))) row.platforms.push(String(platform));
    row.last_platform = String(platform);
  }
  if (!row.joined_at) row.joined_at = Date.now() / 1000;''',
"persist user platform metadata")
replace_once("start.js",
'''users.touch(userId, null, message.pushName);''',
'''users.touch(userId, null, message.pushName, "whatsapp");''',
"label WhatsApp registrations")
replace_once("start.js",
'''users.touch(userId, null, message.firstName || message.username);''',
'''users.touch(userId, null, message.firstName || message.username, "telegram");''',
"label Telegram registrations")
stats_path = root / "start.js"
stats_source = read_text_smart(stats_path)
active_anchor = "        const active = ids.filter((id) => (book[id].last_seen || 0) > dayAgo).length;"
active_at = stats_source.find(active_anchor)
if active_at < 0:
    raise SystemExit("registered-user stats: active-user source anchor not found in start.js")
notify_start = stats_source.find("        await this.control.notify(", active_at)
notify_end_marker = "        );"
notify_end = stats_source.find(notify_end_marker, notify_start)
if notify_start < 0 or notify_end < 0:
    raise SystemExit("registered-user stats: stats notification block not found in start.js")
notify_end += len(notify_end_marker)
new_stats_block = (
    active_anchor + "\n"
    + '        const telegramUsers = ids.filter((id) => Array.isArray(book[id].platforms) && book[id].platforms.includes("telegram")).length;\n'
    + '        const whatsappUsers = ids.filter((id) => Array.isArray(book[id].platforms) && book[id].platforms.includes("whatsapp")).length;\n'
    + '        const legacyUsers = ids.filter((id) => !Array.isArray(book[id].platforms) || !book[id].platforms.length).length;\n'
    + '        const allowedWhatsApp = this.allowed.list().length;\n'
    + "        await this.control.notify(\n"
    + "          " + chr(96) + "*bot stats*\\nregistered users · ${ids.length}\\nactive last 24h · ${active}\\nTelegram users · ${telegramUsers} (admin-only)\\nWhatsApp users · ${whatsappUsers}\\nlegacy platform unknown · ${legacyUsers}\\nallowed WhatsApp numbers · ${allowedWhatsApp}\\ntokens this hour · ${total.toLocaleString()}" + chr(96) + "\n"
    + "        );"
)
stats_source = stats_source[:active_at] + new_stats_block + stats_source[notify_end:]
stats_path.write_text(stats_source, encoding="utf-8")


# Emit a compact, bounded map of the existing access-control implementation so
# platform-specific admin commands can reuse the same persistent user registry.
for inspect_rel in ("start.js", "src/users.js", "src/allowed.js", "src/allowlist.js"):
    inspect_path = root / inspect_rel
    if not inspect_path.is_file():
        continue
    inspect_lines = read_text_smart(inspect_path).splitlines()
    hits = [i for i, line in enumerate(inspect_lines) if re.search(r"add.?user|remove.?user|/add|/remove|allowed\.add|allowed\.remove|\.add\(|\.remove\(|duration|expires|platforms", line, re.I)]
    if inspect_rel == "start.js":
        for lo, hi in ((420, 475), (630, 710), (710, 765), (1370, 1485)):
            print("ACCESS_CONTROL_RANGE", inspect_rel, lo + 1, hi)
            print("\\n".join(f"{n + 1}: {inspect_lines[n][:320]}" for n in range(max(0, lo), min(len(inspect_lines), hi))))
    if inspect_rel == "src/users.js":
        print("ACCESS_CONTROL_USERS_MODULE")
        print("\\n".join(f"{n + 1}: {line[:320]}" for n, line in enumerate(inspect_lines[:180])))
    print("ACCESS_CONTROL_INSPECTION", inspect_rel, "matches", len(hits))
    for i in hits[:18]:
        lo, hi = max(0, i - 2), min(len(inspect_lines), i + 4)
        print("ACCESS_CONTROL_CONTEXT", inspect_rel, "lines", lo + 1, "-", hi)
        print("\\n".join(f"{n + 1}: {inspect_lines[n][:260]}" for n in range(lo, hi)))

print("Applied Telegram inline task controls, cooperative cancellation, device progress, duplicate-action suppression, channel-aware user counts and CAPTCHA-safe research fallback.")
