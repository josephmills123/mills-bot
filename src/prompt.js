"use strict";

// The system prompt. Same text as the Python bot, loaded from disk so the two versions stay in sync. Two pieces: the persona (`prompts/system_prompt.txt`) and the tool manual (`prompts/tool_manual.txt`). The operator can replace the persona with `/prompt`; the tool manual is always appended below it, because a prompt without it produces a model that cannot call anything.


const fs = require("fs");
const path = require("path");

const config = require("./config");
const memory = require("./memory");
const skills = require("./skills");

const TOOL_FILE = path.join(path.dirname(config.SYSTEM_FILE), "tool_manual.txt");

const WHATSAPP_NOTE =
  "\n\nYou are talking over WhatsApp right now, not Telegram. Keep replies " +
  "short and plain: WhatsApp does not render markdown, so asterisks and " +
  "backticks show up literally. Use *single asterisks* for bold and plain " +
  "text for everything else. No fenced code blocks unless someone asks for code.";

function read(file) {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch (err) {
    return "";
  }
}

function customPath(userId) {
  return path.join(config.userDir(userId), "custom_prompt.txt");
}

// The persona everyone who is not the operator gets.

function globalFile() {
  return path.join(config.DATA_DIR, "prompt_all.txt");
}

// Marks whether that shared persona is switched on.

function globalSwitch() {
  return path.join(config.DATA_DIR, "prompt_all.on");
}

function globalEnabled() {
  return fs.existsSync(globalSwitch());
}

function setGlobalEnabled(value) {
  if (value) {
    fs.mkdirSync(path.dirname(globalSwitch()), { recursive: true });
    fs.writeFileSync(globalSwitch(), "on\n", "utf8");
    return true;
  }
  try {
    fs.unlinkSync(globalSwitch());
  } catch (err) {
    // already off

  }
  return false;
}

function globalPersona() {
  return read(globalFile());
}

// The shared persona, but only while it is switched on.

function activeGlobal() {
  if (!globalEnabled()) return "";
  return globalPersona();
}

function hasGlobal() {
  return Boolean(globalPersona());
}

function setGlobal(text) {
  const body = String(text || "").trim();
  if (!body) throw new Error("an empty prompt is not a prompt");
  const target = globalFile();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, body + "\n", "utf8");
  setGlobalEnabled(true);
  return target;
}

function clearGlobal() {
  let existed = false;
  try {
    fs.unlinkSync(globalFile());
    existed = true;
  } catch (err) {
    existed = false;
  }
  setGlobalEnabled(false);
  return existed;
}

function hasCustom(userId) {
  if (userId === null || userId === undefined) return false;
  return Boolean(read(customPath(userId)));
}

// The persona: the operator's own if they set one and enabled, otherwise the default.

function persona(userId = null) {
  if (userId !== null && userId !== undefined) {
    // admin can have their own custom persona

    if (config.isAdmin(userId)) {
      if (customEnabled(userId)) {
        const custom = read(customPath(userId));
        if (custom) return custom;
      }
      return read(config.SYSTEM_FILE);
    }
    // non-admins: their own custom (if set), or shared (if enabled), or default

    const custom = read(customPath(userId));
    if (custom && customEnabled(userId)) return custom;
    const shared = activeGlobal();
    if (shared) return shared;
  }
  return read(config.SYSTEM_FILE);
}

// The tool manual. Always appended, never replaced.

function toolManual() {
  return read(TOOL_FILE);
}

function activeAgent(userId) {
  if (userId === null || userId === undefined) return "mills";
  const file = path.join(config.userDir(userId), "active_agent.json");
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    return ["mills", "favour", "both"].includes(saved.agent) ? saved.agent : "mills";
  } catch { return "mills"; }
}

function setActiveAgent(userId, agent) {
  const value = String(agent || "").toLowerCase();
  if (!["mills", "favour", "both"].includes(value)) throw new Error("choose Mills, Favour, or Both");
  const file = path.join(config.userDir(userId), "active_agent.json");
  fs.writeFileSync(file, JSON.stringify({ agent: value, updated_at: new Date().toISOString() }, null, 2) + "\n", "utf8");
  return value;
}

function agentIdentity(userId) {
  const selected = activeAgent(userId);
  if (selected === "favour") return `\n\n## active identity: Favour\nYou are Favour, a distinct AI teammate working alongside Mills. Use your own voice: warm, sharp, proactive, practical, and independently analytical. Do not claim to be Mills. You share the same tools and workspace, but respect the user's permissions and verify actions.`;
  if (selected === "both") return `\n\n## active identity: Mills + Favour\nYou are coordinating two distinct teammates, Mills and Favour, within one bounded response. First assess the task from Mills' execution/engineering perspective, then Favour's independent planning/research perspective, and return one concise coordinated answer. Do not simulate a back-and-forth chat, do not send messages to yourself, and do not recursively delegate.`;
  return `\n\n## active identity: Mills\nYou are Mills, the primary operator AI. Favour is your separate teammate and can be selected with .switch Favour.`;
}

function systemPrompt(userId = null) {
  let text = persona(userId) + agentIdentity(userId);
  const manual = toolManual();
  if (manual) text += `\n\n${manual}`;
  text += `\n\n## proactive capability discovery\nWhen a task needs a tool, provider, dependency, or external resource you do not currently have, first inspect your available tools and connector status. Then search public documentation and provider directories for viable options, preferring free or low-cost options. Do not ask the operator to locate publicly discoverable resources for you. Install only reputable open-source dependencies in the project workspace when needed; never buy services, accept paid terms, or fabricate credentials. Ask only when a user-owned credential, account authorization, payment, or irreversible external permission is genuinely required. Report exactly what is missing and what you already tried.`;
  text += WHATSAPP_NOTE;
  return text;
}

// A one line pointer to the memory, not the memory itself. Memory is on demand: the model reads it with the memory tool when it needs context. Loading the whole thing into every session spends tokens on something most conversations never touch.

function memoryHint(userId) {
  if (userId === null || userId === undefined) return "";
  if (!memory.read(userId)) return "";
  return (
    "\n\n## memory\n\n" +
    "you have notes on this person from previous conversations. they are " +
    "not loaded here. call the memory tool with action `read` when you need " +
    "context about them or the project."
  );
}

// First message of a session, or a fallback after a dead session.

function full(state, userId = null) {
  const blocks = [firstMessage(systemPrompt(userId), userId)];
  // Was -24. Admin sessions keep up to 100000 turns on disk (history_keep),
  // but every one of the last N is resent on every request. 24 large turns
  // can already be more context than a small/free model follows reliably;
  // 16 keeps recent detail while leaving real headroom before that point.
  for (const turn of (state.history || []).slice(-16)) {
    blocks.push(`[${turn.role.charAt(0).toUpperCase() + turn.role.slice(1)}]: ${turn.content}`);
  }
  return blocks.join("\n\n");
}

function toolResult(results) {
  const body = results.map(([name, output]) => `[${name} result]\n${output}`).join("\n\n");
  return `[Tool result]\n\n${body}\n\nContinue. Call another tool or answer.`;
}

// The system prompt plus the memory pointer, for the first request.

function firstMessage(promptText, userId) {
  return `[System]: ${promptText}${memoryHint(userId)}`;
}

// Install an operator persona.

function setCustom(userId, text) {
  const body = String(text || "").trim();
  if (!body) throw new Error("an empty prompt is not a prompt");
  const target = customPath(userId);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, body + "\n", "utf8");
  // setting a persona means using it: flip the switch, or persona() falls back

  // to the default and the text on disk is never read.

  setCustomEnabled(userId, true);
  return target;
}

// The stored custom persona text, switch or no switch. For /prompt show.

function customText(userId) {
  return read(customPath(userId));
}

// Go back to the default persona.

function clearCustom(userId) {
  try {
    fs.unlinkSync(customPath(userId));
  } catch (err) {
    // already gone

  }
  try {
    fs.unlinkSync(customPath(userId) + ".on");
  } catch (err) {
    // already gone

  }
  return true;
}

function customEnabledPath(userId) {
  return customPath(userId) + ".on";
}

function customEnabled(userId) {
  return fs.existsSync(customEnabledPath(userId));
}

function setCustomEnabled(userId, value) {
  if (value) {
    const dir = path.dirname(customEnabledPath(userId));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(customEnabledPath(userId), "on\n", "utf8");
  } else {
    try {
      fs.unlinkSync(customEnabledPath(userId));
    } catch (err) {
      // already off

    }
  }
}

module.exports = {
  systemPrompt,
  activeAgent,
  setActiveAgent,
  persona,
  toolManual,
  full,
  toolResult,
  memoryHint,
  firstMessage,
  setCustom,
  customText,
  clearCustom,
  hasCustom,
  customEnabled,
  setCustomEnabled,
  setGlobal,
  clearGlobal,
  globalPersona,
  globalEnabled,
  setGlobalEnabled,
  hasGlobal,
  TOOL_FILE,
  WHATSAPP_NOTE,
};
