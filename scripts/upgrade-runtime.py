from pathlib import Path
import sys
root = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.cwd()

def replace_once(path, old, new, label):
    p = root / path
    source = p.read_text()
    if old not in source:
        raise SystemExit(f"{label}: source anchor not found")
    p.write_text(source.replace(old, new, 1))

replace_once("src/config.js", '''  const ids = raw.split(/[,\s]+/).filter(Boolean);
  if (ids.includes(String(userId))) return true;
  // MCP jobs use an isolated session namespace but inherit the authenticated operator's rights.
''', '''  const ids = raw.split(/[,\s]+/).filter(Boolean);
  if (ids.includes(String(userId))) return true;
  // Telegram agents have isolated state namespaces while retaining the same operator identity.
  const telegramScope = String(userId).match(/^(.*):tg:(?:mills|favour)$/);
  if (telegramScope && ids.includes(telegramScope[1])) return true;
  // MCP jobs use an isolated session namespace but inherit the authenticated operator's rights.
''', "Telegram admin scope")

replace_once("start.js", '''    this.client = null;
    this.wa = null;
''', '''    this.client = null;
    this.clients = new Map();
    this.wa = null;
''', "client registry")

replace_once("start.js", '''  getClient() {
    if (!this.client) this.client = new Client(this.auth);
    return this.client;
  }
''', '''  getClient(agentName = "mills") {
    const key = String(agentName || "mills").toLowerCase();
    if (!this.clients.has(key)) this.clients.set(key, new Client(this.auth));
    if (key === "mills") this.client = this.clients.get(key);
    return this.clients.get(key);
  }
''', "per-agent model clients")

p = root / "start.js"
source = p.read_text()
start = source.index("  async incomingTelegram(message) {")
end = source.index("\n  // Download Telegram media", start)
chunk = source[start:end]

def chunk_replace(old, new, label):
    global chunk
    if old not in chunk:
        raise SystemExit(f"{label}: Telegram handler anchor not found")
    chunk = chunk.replace(old, new, 1)

chunk_replace('''    const userId = String(message.userId);
    const chatId = message.chatId;
    const telegram = message.telegramClient || this.telegram;
    const botName = String(message.botName || "mills").toLowerCase();
    let messageText = String(message.text || "").trim();
''', '''    const botName = String(message.botName || "mills").toLowerCase();
    const telegramUserId = String(message.userId);
    // Separate memory, transcript, workspace, lock and client per Telegram agent.
    const userId = telegramUserId + ":tg:" + botName;
    const chatId = message.chatId;
    const telegram = message.telegramClient || this.telegram;
    let messageText = String(message.text || "").trim();
''', "Telegram state namespace")

chunk_replace('''    const called = callMatch ? callMatch[1].toLowerCase() : null;

    // In groups each bot handles only its own invocation. @Both is processed
''', '''    const called = callMatch ? callMatch[1].toLowerCase() : null;

    // Both is a true fan-out: each bot receives its own independent turn and reply.
    // Only Mills performs the fan-out in groups, preventing duplicate dispatch.
    if (called === "both") {
      if (group && botName !== "mills") return;
      const task = messageText.replace(/^\\s*@?(mills|favour|both)\\s*[:,]?\\s*/i, "").trim();
      if (!task) {
        await telegram.sendText(chatId, "Mills and Favour are both ready. Add the task after 'Both'.");
        return;
      }
      const targets = ["mills", "favour"].filter((name) => this.telegramBots.has(name));
      if (!targets.length) {
        await telegram.sendText(chatId, "No Telegram agents are connected right now.");
        return;
      }
      await Promise.allSettled(targets.map((name) => this.incomingTelegram({
        ...message,
        text: name + ": " + task,
        botName: name,
        telegramClient: this.telegramBots.get(name),
      })));
      return;
    }

    // In a private chat, an explicit agent prefix routes to that agent's own bot token.
    if (!group && called && called !== botName && this.telegramBots.has(called)) {
      return this.incomingTelegram({
        ...message,
        text: called + ": " + messageText.replace(/^\\s*@?(mills|favour|both)\\s*[:,]?\\s*/i, "").trim(),
        botName: called,
        telegramClient: this.telegramBots.get(called),
      });
    }

    // In groups each bot handles only its own invocation. @Both is processed
''', "Both fan-out routing")

chunk_replace('''    } else if (called) {
      messageText = messageText.replace(/^\\s*@?(mills|favour|both)\\s*[:,]?\\s*/i, "").trim();
    }

    users.touch(userId, null, message.firstName || message.username);
''', '''    } else if (called) {
      messageText = messageText.replace(/^\\s*@?(mills|favour|both)\\s*[:,]?\\s*/i, "").trim();
    }

    if (!messageText && !message.media) {
      const label = botName === "favour" ? "Favour" : "Mills";
      await telegram.sendText(chatId, label + " is ready. Send the task after the name, for example: '" + label + ": find my latest emails'.");
      return;
    }

    users.touch(userId, null, message.firstName || message.username);
''', "selector-only message handling")

chunk = chunk.replace("      this.getClient(),\n      this.allowed\n", "      this.getClient(botName),\n      this.allowed\n")
chunk = chunk.replace("new Agent(this.getClient(), userId, {", "new Agent(this.getClient(botName), userId, {")
source = source[:start] + chunk + source[end:]
p.write_text(source)

p = root / "tests/run.js"
source = p.read_text()
old = '''if (!config.isAdmin("mcp:12345")) throw new Error("MCP operator admin scope missing");
if (!config.isAdmin("67890") || !config.isAdmin("45678")) throw new Error("comma-separated admin IDs missing");
'''
new = '''if (!config.isAdmin("mcp:12345")) throw new Error("MCP operator admin scope missing");
if (!config.isAdmin("12345:tg:mills") || !config.isAdmin("12345:tg:favour")) throw new Error("isolated Telegram agent admin scope missing");
if (!config.isAdmin("67890") || !config.isAdmin("45678")) throw new Error("comma-separated admin IDs missing");
'''
if old not in source:
    raise SystemExit("admin regression test anchor not found")
source = source.replace(old, new, 1)
anchor = '''}
\`;
const result = spawnSync(process.execPath, ["-e", script],'''
replace = '''}
prompt.setActiveAgent("12345:tg:mills", "mills");
prompt.setActiveAgent("12345:tg:favour", "favour");
if (prompt.activeAgent("12345:tg:mills") !== "mills" || prompt.activeAgent("12345:tg:favour") !== "favour") throw new Error("Mills and Favour persona state is not isolated");
\`;
const result = spawnSync(process.execPath, ["-e", script],'''
if anchor not in source:
    raise SystemExit("persona isolation test anchor not found")
p.write_text(source.replace(anchor, replace, 1))

print("Applied independent Mills/Favour Telegram routing and state isolation.")
