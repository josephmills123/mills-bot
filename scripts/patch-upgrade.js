"use strict";
const fs = require("fs");
const path = require("path");
const root = path.resolve(__dirname, "..");
function edit(file, replacements) {
  const target = path.join(root, file);
  let text = fs.readFileSync(target, "utf8");
  for (const [pattern, replacement, label] of replacements) {
    const next = text.replace(pattern, replacement);
    if (next === text) throw new Error("patch anchor not found: " + file + " / " + label);
    text = next;
  }
  fs.writeFileSync(target, text);
}
const start = path.join(root, "start.js");
let s = fs.readFileSync(start, "utf8");
if (!s.includes('const role = config.env("MILLS_ROLE"')) {
  s = s.replace('    this.auth = authModule.load();\n', '    this.auth = authModule.load();\n    const role = config.env("MILLS_ROLE", "controller").toLowerCase();\n');
}
const begin = s.indexOf('    const botConfigs = [');
const waStart = s.indexOf('    this.wa = new WhatsApp({', begin);
if (begin < 0 || waStart < 0) throw new Error("cannot locate Telegram/WhatsApp boot section");
if (!s.slice(begin, waStart).includes('if (role !== "worker")')) {
  const telegramBlock = s.slice(begin, waStart);
  s = s.slice(0, begin) + '    if (role !== "worker") {\n' + telegramBlock + '    }\n\n' + s.slice(waStart);
}
const waBegin = s.indexOf('    this.wa = new WhatsApp({');
const waEndToken = '    await this.wa.start();';
const waEnd = s.indexOf(waEndToken, waBegin);
if (waBegin < 0 || waEnd < 0) throw new Error("cannot locate WhatsApp startup");
if (!s.slice(waBegin, waEnd).includes('if (role !== "worker")')) {
  const end = waEnd + waEndToken.length;
  const block = s.slice(waBegin, end);
  s = s.slice(0, waBegin) + '    if (role !== "worker") {\n' + block + '\n    }' + s.slice(end);
}
s = s.replace('authDir: path.join(config.ROOT, "auth"),', 'authDir: path.join(config.DATA_DIR, "auth"),');
const notifyStart = s.indexOf('    if (phone) {');
const notifyEndToken = '    }\n  }\n\n  // ------------------------------------------------------------ pairing';
const notifyEnd = s.indexOf(notifyEndToken, notifyStart);
if (notifyStart < 0 || notifyEnd < 0) throw new Error("cannot locate startup pairing notification block");
if (!s.slice(notifyStart, notifyEnd).includes('role === "worker"')) {
  s = s.slice(0, notifyStart) + '    if (role !== "worker") {\n' + s.slice(notifyStart, notifyEnd) + '    }\n' + s.slice(notifyEnd + 6);
}
const waSwitch = /\n    \/\/ Persona switching is handled locally so it costs no model\/API call\.[\s\S]*?\n    \/\/ Common call words select the named persona for this turn\/session\./;
s = s.replace(waSwitch, '\n    // .switch is reserved for the WhatsApp connector model-switch command.\n    // Do not reinterpret it as a Mills/Favour persona selector.\n\n    // Common call words select the named persona for this turn/session.');
const tgSwitch = /\n    const switchMatch = messageText\.match\(\/\^\\.switch\\s\+\(mills\|favour\|both\)\\s\*\$\/i\);[\s\S]*?\n    const turnAgent = called \|\| botName;/;
s = s.replace(tgSwitch, '\n    // .switch is not a Telegram persona command; it belongs to the WhatsApp connector.\n    const turnAgent = called || botName;');
s = s.replace('      const isSwitch = /^\\.switch\\s+(mills|favour|both)\\s*$/i.test(messageText);\n      if (isSwitch) {\n        if (botName !== "mills") return;\n      } else if (called) {', '      if (called) {');
fs.writeFileSync(start, s);
edit("src/auth.js", [[
  'this.apiKey = (source.DEEPSEEK_API_KEY || "").trim();',
  'this.apiKey = String(source.DEEPSEEK_API_KEY || "").trim().replace(/^Bearer\\s+/i, "").replace(/^([\\"\'])(.*)\\1$/, "$2").trim();',
  "normalize API key"
]]);
console.log("Applied runtime safety patches: single Telegram controller, worker-only MCP runners, durable WhatsApp auth, and .switch pass-through.");
