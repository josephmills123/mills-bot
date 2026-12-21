"use strict";

// Pulling tool calls out of a reply. The model writes them as fenced blocks: ```tool_call {"name":"run_shell","arguments":{"command":"ls"}} ``` It also occasionally emits DSML or bare JSON, so every shape is handled.


const TOOL_NAMES = [
  "run_shell",
  "read_file",
  "write_file",
  "list_files",
  "send_file",
  "unpack",
  "notes",
  "checkpoint",
  "undo",
  "task",
  "memory",
  "image",
  "http",
  "wget",
  "scrape",
  "browser",
  "video",
  "device",
  "imgproc",
  "pack",
  "recon",
  "subagent",
  "cron",
  "skill",
  "connector",
  "self",
  "vps",
];

function fromObject(obj) {
  if (!obj || typeof obj !== "object") return null;
  const name = obj.name || obj.tool || obj.function?.name;
  let args = obj.arguments ?? obj.args ?? obj.parameters ?? obj.function?.arguments;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      args = {};
    }
  }
  if (!name || typeof name !== "string") return null;
  if (!TOOL_NAMES.includes(name)) return null;
  return { name, arguments: args && typeof args === "object" ? args : {} };
}

// Find every balanced {...} blob in the text.

function objects(text) {
  const out = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        out.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return out;
}

// A second, no-escaping way to write a file. The normal write_file call asks
// the model to JSON-encode the whole file as one string — every quote,
// backslash and newline escaped. That's exactly where small/free models fall
// apart on anything more than a few lines, producing the broken JSON (and
// sometimes invented DSML-ish syntax) this file otherwise has to repair.
// This fence takes the content completely literally, so there is nothing to
// escape. Shape:
//   ```write_file path/to/file.ext
//   ...raw content, used exactly as written...
//   ```
const WRITE_FILE_FENCE = /```write_file[ \t]+(\S+)\r?\n([\s\S]*?)```/g;

function rawWriteFileCalls(text) {
  const out = [];
  let m;
  WRITE_FILE_FENCE.lastIndex = 0;
  while ((m = WRITE_FILE_FENCE.exec(text)) !== null) {
    out.push({ name: "write_file", arguments: { path: m[1], content: m[2] } });
  }
  return out;
}

// Once a raw write_file block has been read, its content is just file text —
// never a tool call, however much it might look like one (code about tool
// calls is an obvious case). Blank it out before any other scanner runs, so
// nothing inside it can be misread as a second, unintended call.
function stripRawWriteFileFences(text) {
  return String(text || "").replace(/```write_file[ \t]+\S+\r?\n[\s\S]*?```/g, "");
}

function normaliseDsml(text) {
  return String(text || "")
    .replace(/<\|?DSML\|?[^>]*>/g, "")
    .replace(/\|\|DSML\|\|/g, "");
}

function parse(text) {
  if (!text) return [];
  const full = normaliseDsml(text);
  const calls = rawWriteFileCalls(full);
  const body = stripRawWriteFileFences(full);

  // fenced blocks first, in order

  const fence = /```(?:json|tool_call)?\s*([\s\S]*?)```/g;
  let match;
  while ((match = fence.exec(body)) !== null) {
    for (const blob of objects(match[1])) {
      try {
        const call = fromObject(JSON.parse(blob));
        if (call) calls.push(call);
      } catch {
        // not json, skip

      }
    }
  }

  // tool_call tags without fences

  if (!calls.length) {
    const tagged = /(?:<\s*)?tool_call\s*>([\s\S]*?)(?:<\s*\/\s*)?tool_call\s*>/gi;
    while ((match = tagged.exec(body)) !== null) {
      for (const blob of objects(match[1])) {
        try {
          const call = fromObject(JSON.parse(blob));
          if (call) calls.push(call);
        } catch {
          // skip

        }
      }
    }
  }

  // last resort: a bare object anywhere in the reply

  if (!calls.length) {
    for (const blob of objects(body)) {
      try {
        const obj = JSON.parse(blob);
        if (obj && obj.arguments !== undefined) {
          const call = fromObject(obj);
          if (call) calls.push(call);
        }
      } catch {
        // skip

      }
    }
  }

  const seen = new Set();
  const unique = [];
  for (const call of calls) {
    const key = JSON.stringify(call);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(call);
    }
  }
  return unique;
}

// Remove tool markup, thinking blocks and prefix debris from a reply.

function strip(text) {
  let cleaned = normaliseDsml(text || "");
  cleaned = cleaned.replace(/```(?:json|tool_call)?\s*(?:\{[\s\S]*?\})?\s*```/g, "");
  cleaned = cleaned.replace(/<tool_calls\s*>[\s\S]*?<\/tool_calls\s*>/gi, "");
  cleaned = cleaned.replace(/<invoke\b[\s\S]*?<\/invoke\s*>/gi, "");
  cleaned = cleaned.replace(/(?:<\s*)?tool_call\s*>[\s\S]*?(?:<\s*\/\s*)?tool_call\s*>/gi, "");
  cleaned = cleaned.replace(/<thinking>[\s\S]*?<\/thinking>/gi, "");
  cleaned = cleaned.replace(/<\/?thinking>/gi, "");
  cleaned = cleaned.replace(/FINISHED/g, "");
  cleaned = cleaned.replace(/^\s*(?:\[R\]?|[\]>])+\s*/i, "");
  cleaned = cleaned.replace(/\n{3,}/g, "\n\n");
  return cleaned.trim();
}

function looksLikeAttempt(text) {
  if (!text) return false;
  const low = text.toLowerCase();
  if (low.includes("tool_call") || low.includes("dsml")) return true;
  if (low.includes("```write_file")) return true;
  if (TOOL_NAMES.some((name) => low.includes(name) && text.includes("{"))) return true;
  // Pseudo-XML/invoke syntax some small models invent instead of the fence,
  // e.g. <invoke name="run_shell">...</invoke> or similar angle-bracket forms.
  if (/<\s*invoke\b/i.test(text) || /<\|?\s*[a-z_]*invoke/i.test(text)) return true;
  // "name": "run_shell" style key/value pairs outside a valid fence, even if
  // the surrounding JSON is broken enough that fromObject() can't use it.
  return TOOL_NAMES.some((name) => new RegExp('"name"\\s*:?\\s*"?' + name + '"?').test(text));
}

// Phrases that mean "I am about to do it" — said instead of doing it. The model is prone to writing "I'll get on it, first let me check the box" and then stopping, which reads as a finished turn. Catch it and push.

const STALL_PHRASES = [
  "let me ",
  "i'll get on it",
  "i will get on it",
  "getting on it",
  "on it.",
  "one moment",
  "one sec",
  "hold on",
  "first, let me",
  "first let me",
  "i'll start",
  "i will start",
  "starting now",
  "i'm going to",
  "i am going to",
  "give me a",
  "checking now",
  "looking now",
  "i'll check",
  "i will check",
  "i'll look",
  "i will look",
  "i'll ssh",
  "i will ssh",
  "let's see",
  "here goes",
];

function stalling(text) {
  if (!text || text.length > 400) return false;
  const low = text.toLowerCase();
  return STALL_PHRASES.some((phrase) => low.includes(phrase));
}

const REPAIR_PROMPT =
  "That reply contained a tool call that could not be parsed, so nothing ran. " +
  "Send it again as a fenced block and nothing else:\n" +
  "```tool_call\n" +
  '{"name":"run_shell","arguments":{"command":"..."}}\n' +
  "```\n" +
  "No prose, no thinking.";

const NUDGE_PROMPT =
  "You said you would do it and then stopped. Nothing ran. " +
  "Do not describe what you are about to do — send the tool call now, as a " +
  "fenced block and nothing else:\n" +
  "```tool_call\n" +
  '{"name":"run_shell","arguments":{"command":"..."}}\n' +
  "```";

module.exports = {
  TOOL_NAMES,
  parse,
  strip,
  looksLikeAttempt,
  stalling,
  REPAIR_PROMPT,
  NUDGE_PROMPT,
  STALL_PHRASES,
};
