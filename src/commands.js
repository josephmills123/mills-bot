"use strict";

// Commands a WhatsApp user can type at Mills directly. /menu what it can do /ctx usage for this chat /wipe delete the session, the transcript and the saved chats


const config = require("./config");
const stateStore = require("./state");
const quota = require("./quota");
const memory = require("./memory");
const prompt = require("./prompt");
const users = require("./users");

const MENU = `*Mills*

Just talk to me. I can also read and write files, run commands, and send files back.

*commands*
/menu  this
/ctx   your usage
/wipe  start clean. asks whether to keep my memory of you
.switch Mills   switch to Mills
.switch Favour  switch to Favour
.switch Both    coordinated dual-perspective mode
@Mills / @Favour / @Both  call one directly`;

const WIPE_WARN = `*starting over.*

This clears the chat and opens a fresh one straight away.

One thing to decide: *what happens to my memory of you.*

That is the notes I keep outside the chat — what you are building, decisions we settled, things you should not have to repeat. Your files are kept either way.

Reply *keep* to start fresh with your memory intact, or *forget* to wipe it too.`;


function human(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let size = Number(bytes) || 0;
  for (const unit of units) {
    if (size < 1024) return unit === "B" ? `${Math.floor(size)}B` : `${size.toFixed(1)}${unit}`;
    size /= 1024;
  }
  return `${size.toFixed(1)}TB`;
}

function ctxText(userId) {
  const cap = quota.limit(userId);
  const spent = quota.used(userId);
  const left = quota.remaining(userId);

  const row = users.get(userId) || {};
  const label = row.first_name || row.username || "you";
  const lines = [config.isAdmin(userId) ? `*${label} · usage*` : "*your usage*", ""];

  if (cap <= 0) {
    lines.push(`tokens this hour · ${spent.toLocaleString()}`);
    lines.push(config.isAdmin(userId) ? "unlimited" : "no hourly cap");
  } else {
    const pct = Math.min(100, Math.round((spent / cap) * 100));
    const filled = Math.floor(pct / 10);
    lines.push(`${"█".repeat(filled)}${"░".repeat(10 - filled)} ${pct}%`);
    lines.push(`${spent.toLocaleString()} of ${cap.toLocaleString()} tokens this hour`);
    if (left === null) lines.push("unlimited");
    else if (left > 0) lines.push(`${left.toLocaleString()} left`);
    else lines.push(`spent for now, resets ${quota.untilReset(userId)}`);
  }

  const state = stateStore.load(userId);
  const turns = (state.history || []).filter((t) => t.role === "user").length;
  lines.push("");
  lines.push(`messages in this chat · ${turns}`);

  const workspace = config.userWorkspace(userId);
  const names = [];
  const walk = (dir) => {
    for (const entry of require("fs").readdirSync(dir, { withFileTypes: true })) {
      const full = require("path").join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else names.push(full);
    }
  };
  walk(workspace);

  if (names.length) {
    const size = names.reduce((sum, file) => sum + require("fs").statSync(file).size, 0);
    lines.push(`files in your workspace · ${names.length} (${human(size)})`);
  } else {
    lines.push("files in your workspace · none yet");
  }

  lines.push("");
  lines.push(users.quotaLine(userId));
  return lines.join("\n");
}

// Wipe the session, transcript and saved chats. The session is deleted on the server as well when a client is supplied, not just forgotten here — otherwise every wipe leaves a dead chat behind in the person's DeepSeek account. No new session is opened. One is created lazily on the next message, so a wipe never leaves an empty session sitting there.

async function wipe(userId, allFiles = false, client = null) {
  let deleted = 0;

  if (client) {
    const state = stateStore.load(userId);
    const doomed = new Set([state.session_id]);
    for (const row of stateStore.sessionList(userId)) doomed.add(row.id);
    doomed.delete(null);
    doomed.delete(undefined);

    for (const sessionId of doomed) {
      try {
        if (await client.deleteSession(sessionId)) deleted += 1;
      } catch {
        // keep going: one failure must not block the reset

      }
    }
  }

  stateStore.resetUser(userId);
  quota.clear(userId);

  if (allFiles) {
    try {
      require("fs").rmSync(config.userWorkspace(userId), { recursive: true, force: true });
    } catch {
      // already gone

    }
  }

  const state = stateStore.blank();
  state.session_id = null;
  state.active_session = null;
  stateStore.save(userId, state);
  return { state, deleted };
}

// Handle a message that starts with "/". Returns the reply text, or null when it is not a command.

async function handle(text, userId, client = null, allowed = null) {
  const body = String(text || "").trim();
  if (!body.startsWith("/")) return null;

  const parts = body.split(/\s+/);
  const name = parts[0].toLowerCase().split("@")[0];
  // the raw remainder, so a pasted multi-line prompt keeps its line breaks

  const arg = body.slice(parts[0].length).trim();

  switch (name) {
    case "/menu":
    case "/help":
    case "/start":
      return MENU;

    case "/ctx":
      return ctxText(userId);

    case "/promptall": {
      if (!config.isAdmin(userId)) return "no such command.";

      const choice = arg.trim();
      const lowered = choice.toLowerCase();

      if (["on", "enable", "active"].includes(lowered)) {
        if (!prompt.hasGlobal()) {
          return (
            "there is no shared prompt saved yet. set one first with " +
            "`/promptall <text>`, then you can switch it on and off."
          );
        }
        prompt.setGlobalEnabled(true);
        return "*shared persona is on.* everyone except you gets it from their next message.";
      }

      if (["off", "disable", "pause"].includes(lowered)) {
        if (!prompt.hasGlobal()) return "there is no shared prompt saved to switch off.";
        prompt.setGlobalEnabled(false);
        return (
          "*shared persona is off.* everyone is back on the default, and your " +
          "text is kept for when you switch it on again."
        );
      }

      if (["clear", "reset", "default", "delete"].includes(lowered)) {
        if (!prompt.clearGlobal()) return "there was no shared prompt to clear.";
        return "*everyone is back on the default persona.*";
      }

      if (["show", "read", "current"].includes(lowered)) {
        if (!prompt.hasGlobal()) {
          return "everyone else is on the default persona. send `/promptall <text>` to replace it.";
        }
        const shared = prompt.globalPersona();
        const stateLine = prompt.globalEnabled() ? "on" : "off";
        return `*the shared persona* — ${stateLine} (${shared.length} chars)\n\n${shared.slice(0, 3000)}`;
      }

      if (!choice) {
        return (
          "*the shared persona*\n\n" +
          "this is what everyone except you talks to.\n\n" +
          "• `/promptall <your text>` — paste it right here\n" +
          "• send a `.txt` file with `/promptall` as the caption\n\n" +
          "the tool manual is added below it automatically, same as `/prompt`.\n\n" +
          "`/promptall on` and `/promptall off` switch it live without losing " +
          "the text. `/promptall show` reads it, `/promptall clear` deletes it. " +
          "your own `/prompt` is never affected."
        );
      }

      try {
        prompt.setGlobal(choice);
      } catch (err) {
        return `could not set it: ${err.message}`;
      }
      return (
        `*shared persona replaced and switched on* (${choice.length} chars). ` +
        "the tool manual sits below it.\n\n" +
        "It applies from each person's next message. your own prompt is untouched.\n\n" +
        "`/promptall off` switches everyone back without losing this text."
      );
    }

    case "/prompt": {
      // Personal persona: the operator AND any number the operator added with

      // /addsudo may set their own. Each is keyed by their own id, so no sudo

      // ever sees another person persona.

      const canPrompt = config.isAdmin(userId) || (allowed && allowed.has(userId));
      if (!canPrompt) return "no such command.";

      const choice = arg.trim();
      const lowered = choice.toLowerCase();

      if (["clear", "reset", "default", "off"].includes(lowered)) {
        if (!prompt.hasCustom(userId)) return "there was no custom prompt to clear.";
        prompt.clearCustom(userId);
        await wipe(userId, false, client);
        return "*back to the default persona.*\n\nFresh chat, so it applies from your next message.";
      }

      if (["show", "read", "current"].includes(lowered)) {
        if (!prompt.hasCustom(userId)) {
          return "you are on the default persona. send `/prompt <text>` to replace it.";
        }
        const bodyText = prompt.customText(userId);
        return `*your persona* (${bodyText.length} chars)\n\n${bodyText.slice(0, 3000)}`;
      }

      if (!choice) {
        return (
          "*your persona*\n\n" +
          "send it one of two ways:\n\n" +
          "• `/prompt <your text>` — paste it right here\n" +
          "• send a `.txt` file with `/prompt` as the caption\n\n" +
          "the tool manual is added below whatever you send, automatically. " +
          "you cannot remove it, because then nothing can be called.\n\n" +
          "`/prompt show` to read it, `/prompt clear` to go back to the default."
        );
      }

      try {
        prompt.setCustom(userId, choice);
      } catch (err) {
        return `could not set it: ${err.message}`;
      }
      await wipe(userId, false, client);
      return (
        `*persona replaced* (${choice.length} chars). the tool manual sits below it.\n\n` +
        "Fresh chat, so it applies from your next message."
      );
    }

    case "/wipe": {
      const choice = arg.trim().toLowerCase();

      // memory is the part people do not expect to lose, so it is never taken

      // without being asked

      const finish = (deleted, forgot, allFiles) => {
        let body = "*clean slate.*\n\nThe chat is gone and you are on a fresh one.";
        if (deleted) body += `\n${deleted} session(s) deleted on the server too.`;
        body += forgot
          ? "\n\n*Memory wiped.* I do not know you any more — introduce yourself."
          : "\n\nMemory kept. I still know what we were working on.";
        body += allFiles
          ? "\nWorkspace files are gone too."
          : "\nYour files are untouched.";
        return body;
      };

      if (["keep", "keep memory", "yes", "confirm", "now"].includes(choice)) {
        const { deleted } = await wipe(userId, false, client);
        return finish(deleted, false, false);
      }
      if (["forget", "memory", "wipe memory"].includes(choice)) {
        const { deleted } = await wipe(userId, false, client);
        memory.clear(userId);
        return finish(deleted, true, false);
      }
      if (["all yes", "everything"].includes(choice)) {
        const { deleted } = await wipe(userId, true, client);
        memory.clear(userId);
        return finish(deleted, true, true);
      }
      return WIPE_WARN;
    }

    default:
      return `unknown command. /menu shows everything.`;
  }
}

module.exports = { handle, MENU, WIPE_WARN, ctxText, wipe, human };
