# Source inspection and runtime tests now ship the independent heartbeat helper.
# Bounded Qwen readiness checks keep controller startup independent of model download speed.
# Runtime patching supports non-blocking Qwen startup with bounded local-to-remote fallback.
from pathlib import Path
import sys
root = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.cwd()

def replace_once(path, old, new, label):
    p = root / path
    source = p.read_text()
    if old not in source:
        raise SystemExit(f"{label}: source anchor not found")
    p.write_text(source.replace(old, new, 1))



# Queue workers use a focused tool manual to reduce local-model prefill time.
research_manual = """## Research worker tools

## Calling tools
To call a tool, output exactly one fenced block and nothing else. Use this exact syntax:

```tool_call
{"name":"TOOL_NAME","arguments":{...}}
```

Never use XML/DSML tags or bare JSON. Example browser search:

```tool_call
{"name":"browser","arguments":{"action":"goto","url":"https://www.google.com/search?q=residential+roofing+online+estimate+Connecticut"}}
```

Example team message:

```tool_call
{"name":"team","arguments":{"action":"send","collab_id":"COLLAB_ID","to":"mills","message":"I am researching my assigned states and will share verified results shortly."}}
```

### browser
Use the browser tool for real web navigation.
- Search with action=goto and a Google or Bing search URL.
- Open official company websites and inspect their service-area and estimate pages.
- Use action=click for links, action=type for form fields, and action=screenshot for visual checks.
- Do not claim a booking is confirmed unless the site displays a confirmed appointment.

### scrape
Use scrape with mode=text or mode=links and the exact page URL.
Prefer official company pages over directory snippets. Extract service areas, residential roofing coverage, published business phone/address, and exact quote or booking links.

### http
Use http with method=GET and url for public pages or APIs. Use POST only when explicitly required and authorized. For the explicitly authorized 26-property roofing task, submit only free roof-inspection requests or the earliest available FREE inspection using the supplied addresses and contact details. Never submit paid services, deposits, contracts, financing, or optional add-ons; leave promotional SMS/marketing consent unchecked. If required consent or a fee is involved, stop that property's submission and report it.

### wget
Use wget with url and output path when a public file needs downloading.

### list_files, read_file, write_file
Use list_files to inspect the starter directory. Use read_file and write_file for research files. Save partial verified results in the research folder as JSON.

### run_shell
Use run_shell for safe local data processing, JSON validation, deduplication and spreadsheet preparation. Never run destructive commands.

### memory
Use memory action=read when prior project context is needed. Use memory action=write only for durable project facts.

### team
Both agents share the collaboration mailbox. Use the exact collaboration ID supplied in the task.
- Read: action=read, collab_id.
- Send: action=send, collab_id, to, message.
- Status: action=status, collab_id.
Recipients can be mills, favour or both. Share a concise plan first, then verified findings every five states. Read the other agent's findings before finalizing.

## Research procedure
1. Start with one browser search tool call. Do not narrate before the first tool call.
2. Search each assigned state for residential roofing companies with online quote or appointment pages.
3. Verify the company on its own domain and confirm the state is in its service area.
4. Capture the exact quote URL and classify it as appointment calendar, instant estimate, or callback/quote request.
5. Record published business contact details only. Never invent a company, phone number, address, booking URL or service area.
6. A directory listing is a lead, not proof. Verify it on the company's own website.
7. Save progress every five states, share it with the teammate, and continue from the latest saved file.
8. Return valid JSON with state, company, official_site, quote_url, booking_type, business_phone, business_address, sources and verification_status.
9. For the explicitly authorized 26-property roofing task, submit a free roof-inspection request or book the earliest available FREE inspection using only the exact supplied address and supplied contact details. Do not use sudo, apt, npm, pip, install packages, or attempt to launch/install Playwright. If the existing browser tool is unavailable, use the existing HTTP/scrape tools and inspect the official form endpoint; if a JavaScript-only calendar cannot be completed with existing tools, mark it as blocked and provide the direct link rather than pretending it was booked. Before retrying any submission, check for a prior confirmation to avoid duplicates. A callback form is only a request submitted, not a confirmed appointment.
10. Do not call a quote request a confirmed booking. Be explicit when a state has no verified result.
""";
(root / "prompts").mkdir(parents=True, exist_ok=True);
(root / "prompts" / "tool_manual_research.txt").write_text(research_manual.strip() + "\n", encoding="utf-8");
if "Do not submit live quote or booking forms" in research_manual or "26-property roofing task" not in research_manual:
    raise SystemExit("Roofing submission authorization manual is missing or contradictory")
replace_once("src/config.js", '''  const ids = raw.split(/[,\s]+/).filter(Boolean);
  if (ids.includes(String(userId))) return true;
  // MCP jobs use an isolated session namespace but inherit the authenticated operator's rights.
''', '''  const ids = raw.split(/[,\s]+/).filter(Boolean);
  if (ids.includes(String(userId))) return true;
  // Telegram agents have isolated state namespaces while retaining the same operator identity.
  const telegramScope = String(userId).match(/^(.*):tg:(?:mills|favour)(?::chat:.*)?$/);
  if (telegramScope && ids.includes(telegramScope[1])) return true;
  // MCP jobs use an isolated session namespace but inherit the authenticated operator's rights.
''', "Telegram admin scope")
replace_once("src/config.js", 'if (String(userId).startsWith("mcp:") && ids.includes(String(userId).slice(4))) return true;', '''const mcpScope = String(userId).match(/^mcp[:-]([^:]+)(?::tg:(?:mills|favour))?$/);
  if (mcpScope && ids.includes(mcpScope[1])) return true;''', "Windows-safe MCP admin scope")

replace_once("start.js", '''    this.client = null;
    this.wa = null;
''', '''    this.client = null;
    this.clients = new Map();
    this.wa = null;
''', "client registry")

replace_once("start.js", '''  async boot() {
''', '''  getAgentClient(agentName = "mills") {
    const key = String(agentName || "mills").toLowerCase();
    if (!this.clients.has(key)) {
      let client;
      if (key === "favour") {
        const remoteFallback = new Client(this.auth);
        remoteFallback.timeoutMs = 60000;
        remoteFallback.maxRetries = 1;
        remoteFallback.maxAskRetries = 1;
        client = new Client({
          apiKey: config.env("FAVOUR_LOCAL_API_KEY", "ollama"),
          baseUrl: config.env("FAVOUR_LOCAL_BASE_URL", "http://127.0.0.1:11434/v1"),
          model: config.env("FAVOUR_LOCAL_MODEL", "qwen3-vl:4b-instruct"),
        });
        client.timeoutMs = 90000;
        client.maxTokens = 400;
        client.temperature = 0.1;
        client.maxRetries = 1;
        client.maxAskRetries = 1;
        client.fallbackClient = remoteFallback;
        const localChat = client.chat.bind(client);
        client.chat = async (messages) => localChat(messages.map((message, index) =>
          index === 0 && message.role === "system"
            ? { ...message, content: message.content + "\\n\\nYou are running on a local Qwen model. Preserve the identity and instructions already present in this system message. Be concise and practical. When a tool is needed, output exactly one valid fenced tool_call block with JSON containing name and arguments. Use only tool names and argument fields from the tool manual. Never emit XML, DSML, pseudo-XML, bare JSON, or invented commands. Do not expose hidden reasoning. /no_think" }
            : message
        ));
        const localAsk = client.ask.bind(client);
        client.ask = async (...args) => {
          const result = await localAsk(...args);
          if (/^(request failed|auth failed)/i.test(String(result && result.text || ""))) {
            console.error("[favour-local] local model unavailable; using the remote backup brain:", result.text);
            return remoteFallback.ask(...args);
          }
          return result;
        };
        client.powHeader = (...args) => remoteFallback.powHeader(...args);
        client.model = config.env("FAVOUR_LOCAL_MODEL", "qwen3-vl:4b-instruct");
        client.brainName = "Favour local Qwen3-VL";
        client.describeImage = async (filePath, question) => {
          const image = fs.readFileSync(filePath).toString("base64");
          const response = await fetch(config.env("FAVOUR_LOCAL_IMAGE_URL", "http://127.0.0.1:11434/api/chat"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              model: client.model,
              stream: false,
              think: false,
              options: { temperature: 0.1, num_predict: 512 },
              messages: [{ role: "user", content: question || "Describe this screenshot accurately, including visible text, buttons and their approximate positions.", images: [image] }]
            }),
            signal: AbortSignal.timeout(180000)
          });
          if (!response.ok) throw new Error("Local vision model returned HTTP " + response.status + ": " + (await response.text()).slice(0, 300));
          const data = await response.json();
          const description = data.message && data.message.content;
          if (typeof description !== "string" || !description.trim()) throw new Error("Local vision model returned an empty image description");
          return description.trim();
        };
      } else {
        client = new Client(this.auth);
        client.model = modelSwitch.current(this.auth.model);
        if (key === "mills" && config.env("FAVOUR_LOCAL_LLM", "true").toLowerCase() !== "false") {
          const localVisionClient = this.getAgentClient("favour");
          client.fallbackClient = localVisionClient;
          if (typeof localVisionClient.describeImage === "function") {
            client.describeImage = (...args) => localVisionClient.describeImage(...args);
          }
        }
      }
      this.clients.set(key, client);
    }
    return this.clients.get(key);
  }

  async boot() {
''', "per-agent model clients")

# If the local Qwen service is disabled, use the configured remote model directly.
replace_once("start.js", 'if (key === "favour") {', 'if (key === "favour" && config.env("FAVOUR_LOCAL_LLM", "true").toLowerCase() !== "false") {', "bypass unavailable Favour local model")
replace_once("start.js", '''        client = new Client(this.auth);
        client.model = modelSwitch.current(this.auth.model);''', '''        client = new Client(this.auth);
        client.timeoutMs = 30000;
        client.maxRetries = 1;
        client.maxAskRetries = 1;
        client.model = modelSwitch.current(this.auth.model);''', "bound Mills model retries")

replace_once("start.js", """  async boot() {
    this.auth = authModule.load();
""", """  async boot() {
    this.auth = authModule.load();

    const adminId = config.env("ADMIN_ID");
    const bookingSource = path.join(config.ROOT, "data", "us-catering-booking-platforms.json");
    if (adminId && fs.existsSync(bookingSource)) {
      const operatorSessions = [adminId, adminId + ":tg:mills", adminId + ":tg:favour"];
      for (const sessionId of operatorSessions) {
        const researchDir = path.join(config.userWorkspace(sessionId), "research");
        fs.mkdirSync(researchDir, { recursive: true });
        const savedDirectory = path.join(researchDir, "us-catering-booking-platforms.json");
        if (!fs.existsSync(savedDirectory)) fs.copyFileSync(bookingSource, savedDirectory);
      }
    }
""", "persist researched catering directory in admin workspace")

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
    const chatId = message.chatId;
    // Isolate each chat's transcript, lock, steer queue and pending replies.
    // A group turn must never consume a private DM and answer it in the group.
    const userId = telegramUserId + ":tg:" + botName + ":chat:" + String(chatId);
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
      if (!this.telegramBots.has("mills") || !this.telegramBots.has("favour")) {
        await telegram.sendText(chatId, "Both needs both Telegram bots connected. Check TELEGRAM_BOT_TOKEN and FAVOUR_TELEGRAM_BOT_TOKEN.");
        return;
      }
      const targets = ["mills", "favour"];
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
    const bookingSource = path.join(config.ROOT, "data", "us-catering-booking-platforms.json");
    if (fs.existsSync(bookingSource)) {
      const researchDir = path.join(config.userWorkspace(userId), "research");
      fs.mkdirSync(researchDir, { recursive: true });
      const savedDirectory = path.join(researchDir, "us-catering-booking-platforms.json");
      if (!fs.existsSync(savedDirectory)) fs.copyFileSync(bookingSource, savedDirectory);
    }
''', "selector-only message handling")

chunk = chunk.replace("      this.getClient(),\n      this.allowed\n", "      this.getAgentClient(botName),\n      this.allowed\n")
chunk = chunk.replace("new Agent(this.getClient(), userId, {", "new Agent(this.getAgentClient(botName), userId, {")
# Clear active-task state and typing heartbeat using the handler's actual finally block.
finally_pos = chunk.rfind("finally {")
if finally_pos < 0:
    raise SystemExit("Telegram handler has no finally block for task cleanup")
finally_body = finally_pos + len("finally {")
cleanup = """
      const typingTicker = this.telegramTypingTimers && this.telegramTypingTimers.get(userId);
      if (typingTicker) clearInterval(typingTicker);
      if (this.telegramTypingTimers) this.telegramTypingTimers.delete(userId);
      if (this.activeTelegramTasks) this.activeTelegramTasks.delete(userId);
"""
if "this.activeTelegramTasks.delete(userId)" not in chunk:
    chunk = chunk[:finally_body] + cleanup + chunk[finally_body:]

source = source[:start] + chunk + source[end:]
p.write_text(source)

p = root / "tests/run.js"
source = p.read_text()
old = '''if (!config.isAdmin("mcp:12345")) throw new Error("MCP operator admin scope missing");
if (!config.isAdmin("67890") || !config.isAdmin("45678")) throw new Error("comma-separated admin IDs missing");
'''
new = '''if (!config.isAdmin("mcp:12345")) throw new Error("MCP operator admin scope missing");
if (!config.isAdmin("mcp-12345:tg:mills") || !config.isAdmin("mcp-12345:tg:favour")) throw new Error("agent-scoped MCP admin identities missing");
if (!config.isAdmin("67890") || !config.isAdmin("45678")) throw new Error("comma-separated admin IDs missing");
'''
if old not in source:
    raise SystemExit("admin regression test anchor not found")
source = source.replace(old, new, 1)
anchor = '''}
`;
const result = spawnSync(process.execPath, ["-e", script],'''
replace = '''}
prompt.setActiveAgent("12345:tg:mills", "mills");
prompt.setActiveAgent("12345:tg:favour", "favour");
if (prompt.activeAgent("12345:tg:mills") !== "mills" || prompt.activeAgent("12345:tg:favour") !== "favour") throw new Error("Mills and Favour persona state is not isolated");
`;
const result = spawnSync(process.execPath, ["-e", script],'''
if anchor not in source:
    raise SystemExit("persona isolation test anchor not found")
p.write_text(source.replace(anchor, replace, 1))


replace_once("src/mcp_queue.js", """    if (this.timer.unref) this.timer.unref();
""", "", "keep MCP workers alive")

# Device work must be dispatched to the runner that actually owns the device.
replace_once("src/mcp_queue.js", 'const { Agent } = require("./agent");', '''const { Agent } = require("./agent");
const tools = require("./tools");
const prompt = require("./prompt");
const { spawn } = require("child_process");
const path = require("path");''', "load independent task heartbeat process")
replace_once("src/mcp_queue.js", 'get enabled() { return Boolean(config.env("MCP_URL") && config.env("MCP_TOKEN")); }', '''get enabled() { return ["worker", "controller"].includes(config.env("MILLS_ROLE", "controller").toLowerCase()) && Boolean(config.env("MCP_URL") && config.env("MCP_TOKEN")); }''', "only device workers poll the shared queue")
replace_once("src/mcp_queue.js", '''    let task = null;
    try {
      const next = await this.request("/runner/next");
      task = next.task;
      if (!task) return;
      const operator = config.env("ADMIN_ID") || "operator";
      const userId = `mcp:${operator}`;
      const agent = new Agent(this.client, userId);
      const result = await agent.turn(task.task);
      await this.request("/runner/complete", { method: "POST", body: JSON.stringify({ id: task.id, result: result.text || "Task finished." }) });
    } catch (error) {
      if (task?.id) {
        try { await this.request("/runner/complete", { method: "POST", body: JSON.stringify({ id: task.id, error: error.message }) }); } catch {}
      }
      console.error("[mcp] queue error:", error.message);
    } finally { this.busy = false; }''', '''    let task = null;
    const worker = config.env("MILLS_WORKER_TYPE", "general").toLowerCase();
    const workerId = config.env("MILLS_WORKER_ID") || [worker, config.env("GITHUB_RUN_ID", "local"), config.env("GITHUB_RUN_ATTEMPT", "1"), config.env("GITHUB_JOB", "job"), process.pid].join(":");
    try {
      const next = await this.request("/runner/next?worker=" + encodeURIComponent(worker) + "&worker_id=" + encodeURIComponent(workerId));
      task = next.task;
      if (!task) return;
      const operator = config.env("ADMIN_ID") || "operator";
      const agentName = String(task.agent || "mills").toLowerCase() === "favour" ? "favour" : "mills";
      const userId = `mcp-${operator}:tg:${agentName}`;
      prompt.setActiveAgent(userId, agentName);
      const heartbeat = setInterval(() => {
        this.request("/runner/heartbeat", { method: "POST", body: JSON.stringify({ id: task.id, worker, worker_id: workerId }) })
          .catch((error) => console.error("[mcp] heartbeat failed:", error.message));
      }, 15000);
      const heartbeatChild = spawn(process.execPath, [path.join(__dirname, "..", "scripts", "task-heartbeat.js"), task.id, worker, workerId, process.pid], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
      heartbeatChild.on("error", (error) => console.error("[mcp] independent heartbeat spawn failed:", error.message));
      if (heartbeatChild.stderr) heartbeatChild.stderr.on("data", (chunk) => console.error("[mcp] independent heartbeat:", String(chunk).trim()));
      await this.request("/runner/heartbeat", { method: "POST", body: JSON.stringify({ id: task.id, worker, worker_id: workerId }) })
        .catch((error) => console.error("[mcp] initial heartbeat failed:", error.message));
      let result;
      try {
        const devicePrefix = "DEVICE_TASK_JSON:";
        if (String(task.task || "").startsWith(devicePrefix)) {
          const payload = JSON.parse(String(task.task).slice(devicePrefix.length));
          if (!payload || !["android", "windows"].includes(payload.target)) throw new Error("invalid deterministic device task");
          const output = await tools.run(userId, { name: "device", arguments: { ...(payload.args || {}), target: payload.target } });
          result = { text: String(output || "") };
        } else {
          const agentClient = typeof this.client === "function" ? this.client(agentName) : this.client;
          let agent;
          agent = new Agent(agentClient, userId, {
            progress: async (checkpoint) => {
              const historyTail = agent && agent.state && Array.isArray(agent.state.history)
                ? agent.state.history.slice(-4).map((entry) => ({ role: entry.role, content: String(entry.content || "").slice(0, 1200) }))
                : [];
              const snapshot = {
                prompt: task.task,
                status: agent && agent.state && agent.state.active_task ? agent.state.active_task.status : "running",
                updated_at: Date.now(),
                checkpoint: String(checkpoint || "").slice(0, 6000),
                history_tail: historyTail
              };
              await this.request("/runner/checkpoint", { method: "POST", body: JSON.stringify({ id: task.id, worker, worker_id: workerId, checkpoint: JSON.stringify(snapshot).slice(0, 30000) }) })
                .catch((error) => console.error("[mcp] checkpoint save failed:", error.message));
            }
          });
          // A queue task must not inherit a previous task's enormous chat transcript.
          // Keep the workspace and memory files shared, but start this model session clean.
          let recoveryContext = "";
          if (task.checkpoint) {
            try {
              const savedCheckpoint = JSON.parse(task.checkpoint);
              const checkpointHistory = (Array.isArray(savedCheckpoint.history_tail) ? savedCheckpoint.history_tail : [])
                .filter((entry) => entry && entry.role !== "user")
                .slice(-2)
                .map((entry) => ({ role: entry.role, content: String(entry.content || "").slice(0, 700) }));
              recoveryContext = JSON.stringify({
                status: savedCheckpoint.status || "paused",
                progress: String(savedCheckpoint.checkpoint || "").slice(-3000),
                history_tail: checkpointHistory
              });
            } catch {
              recoveryContext = String(task.checkpoint).slice(0, 4000);
            }
          }
          agent.state.history = [];
          agent.state.session_id = null;
          agent.state.parent_message_id = null;
          agent.state.active_task = null;
          agent.state.pending_tool = null;
          agent.autoContinueDepth = 0;
          agent.save();
          const resume = recoveryContext
            ? task.task + "\\n\\n[COMPACT RECOVERY CHECKPOINT]\\n" + recoveryContext + "\\nContinue from the last verified completed step. Inspect saved output files and existing confirmations before repeating any external action."
            : task.task;
          result = await agent.turn(resume);
          let finalText = String(result && result.text || "").trim();
          let continuationCount = 0;
          // Agent checkpoint state is authoritative; models use several pause phrasings.
          const isPaused = () => Boolean(agent.state && agent.state.active_task && agent.state.active_task.status === "paused") ||
            /connection paused before the next step|send continue.*resume from the checkpoint|saved (?:the )?completed work and paused|paused before the next action|send continue and i'll inspect the checkpoint|no unfinished task to resume/i.test(finalText);
          // Never burn eight continuation batches when the provider failed before any tool ran.
          const hasToolExecution = () => (agent.state.history || []).some((entry) => entry && entry.role === "tool");
          while (isPaused() && continuationCount < 8 && hasToolExecution()) {
            const activeTask = agent.state && agent.state.active_task;
            if (activeTask) {
              await this.request("/runner/checkpoint", { method: "POST", body: JSON.stringify({ id: task.id, worker, worker_id: workerId, checkpoint: JSON.stringify({ prompt: task.task, status: activeTask.status, updated_at: Date.now(), active_task: activeTask, history_tail: (agent.state.history || []).slice(-4).map((entry) => ({ role: entry.role, content: String(entry.content || "").slice(0, 1200) })) }).slice(0, 30000) }) })
                .catch((error) => console.error("[mcp] pause checkpoint failed:", error.message));
              result = await agent.turn("continue");
            } else {
              const recoveryPrompt = resume + "\\n\\n[RECOVERY NUDGE] The previous attempt paused without an active step. Start now with exactly one browser search tool call for the first assigned state. Do not narrate before using the tool.";
              result = await agent.turn(recoveryPrompt);
            }
            finalText = String(result && result.text || "").trim();
            continuationCount += 1;
          }
          if (isPaused()) {
            const providerError = agent.state && agent.state.active_task && agent.state.active_task.last_error;
            result = { text: "error: task paused after " + continuationCount + " continuation batches; checkpoint retained. " +
              (providerError ? "Provider error: " + providerError : finalText) };
          }
        }
      } finally {
        clearInterval(heartbeat);
        if (heartbeatChild && !heartbeatChild.killed) heartbeatChild.kill();
      }
      const finalText = String(result && result.text || "").trim();
      const failed = /^(request failed|auth failed|error:|no active task|no unfinished task to resume|sudo:|permission denied|traceback|exception)/i.test(finalText) || /\\b(?:could not|couldn\\x27t|unable to|failed to|cannot install|not installed)\\b/i.test(finalText);
      await this.request("/runner/complete", { method: "POST", body: JSON.stringify({ id: task.id, agent: agentName, worker, worker_id: workerId, result: failed ? "" : (finalText || "Task finished."), error: failed ? finalText : "" }) });
    } catch (error) {
      if (task?.id) {
        try { await this.request("/runner/complete", { method: "POST", body: JSON.stringify({ id: task.id, agent: agentName, worker, worker_id: workerId, error: error.message }) }); } catch {}
      }
      console.error("[mcp] queue error:", error.message);
    } finally { this.busy = false; }''', "route deterministic device tasks to the correct live runner and keep task leases alive")


replace_once("start.js", """    this.mcpQueue.start(this.getClient());
    log(BANNER);""", """    const queueStarted = this.mcpQueue.start((agentName) => this.getAgentClient(agentName));
    if ((isWorker || config.env("MILLS_WORKER_TYPE", "general").toLowerCase() === "controller") && !queueStarted) throw new Error("MCP task runner requires MCP_URL and MCP_TOKEN");
    log(BANNER);""", "start agent-aware controller and worker queues")

replace_once("src/tools.js", 'const deviceTools = require("./device_tools");', """const deviceTools = require("./device_tools");
const ms365Mcp = require("./ms365_mcp");""", "Outlook MCP import")
replace_once("src/tools.js", "const HANDLERS = {", """async function ms365Tool(userId, args) {
  return ms365Mcp.run(userId, args);
}

const HANDLERS = {""", "Outlook MCP handler")
replace_once("src/tools.js", """  connector: connectorTool,
};""", """  connector: connectorTool,
  ms365: ms365Tool,
};""", "Outlook MCP registration")
replace_once("src/toolcalls.js", """  "connector",
];""", """  "connector",
  "ms365",
];""", "Outlook MCP parser registration")

manual_path = root / "prompts/tool_manual.txt"
manual = manual_path.read_text()
if "### ms365" not in manual:
    manual += """

---

### ms365 — Microsoft 365 / Outlook

Use this connector for Outlook mail, calendar and contacts. It runs the Softeria Microsoft 365 MCP server with the Outlook preset. First-time setup:

1. Call `ms365` with action `login`.
2. Give the operator the device-login URL and code returned by Microsoft. They complete sign-in in their browser.
3. Call `ms365` with action `verify` to confirm the account.
4. Call action `list` (optionally with a query such as `mail`) to discover exact tool names and argument schemas. Then call the exact tool.

Check connection:
```tool_call
{"name":"ms365","arguments":{"action":"status"}}
```

Start Microsoft sign-in:
```tool_call
{"name":"ms365","arguments":{"action":"login"}}
```

Discover Outlook tools:
```tool_call
{"name":"ms365","arguments":{"action":"list","query":"mail"}}
```

Execute a discovered Outlook tool:
```tool_call
{"name":"ms365","arguments":{"action":"call","tool":"EXACT_TOOL_NAME","arguments":{}}}
```

Never guess Microsoft tool names or argument fields. Use the schema returned by discovery. The Microsoft login cache is stored under the encrypted Mills state directory and survives normal runner restarts.
"""
    manual_path.write_text(manual)

manual = manual_path.read_text()
if "### US catering booking directory" not in manual:
    manual += """

---

### US catering booking directory

A researched starter directory is saved at research/us-catering-booking-platforms.json in the operator workspace. When asked to find US catering booking sites, read this file first. Expand it by state, metro, platform and local caterer when useful. For every added entry, save the website, service area, exact cities/states if published, booking or quote method, whether it is instant booking or request-only, and the source URL plus checked date. Do not describe a directory or quote request as a confirmed appointment. Save new findings back to the same JSON file so future sessions can continue from it.

When the operator later asks to book or schedule a tasting/appointment, check the exact event ZIP, date and vendor availability first. Fill out only the information the operator has approved. Before committing a payment, deposit, contract, or final booking, show the exact vendor, date/time, total and terms and obtain explicit approval.
"""
    manual_path.write_text(manual)

manual = manual.replace(
    "Android actions: `status`, `screenshot`, `tap`, `swipe`, `type`, `key`, `launch`, `apps`, `back`, `home`, `notifications`.",
    "Android actions: `status`, `screenshot`, `install`, `tap`, `swipe`, `type`, `key`, `launch`, `apps`, `back`, `home`, `notifications`. For `install`, provide `file` with an APK already downloaded inside the Mills workspace. The worker verifies the ADB install result before reporting success."
)
manual = manual.replace(
    "Windows actions: `status`, `screenshot`, `click`, `type`, `key`, `launch`, `processes`.",
    "Windows actions: `status`, `screenshot`, `click`, `type`, `key`, `launch`, `install`, `apps`, `processes`. For `install`, provide the exact Winget package ID in `package`; Mills verifies the install result. `apps` lists installed applications."
)
manual_path.write_text(manual)

replace_once("tests/run.js", 'console.log("Mills tests passed:', '''const toolsModule = require("../src/tools");
const parserSource = fs.readFileSync(path.join(root, "src/toolcalls.js"), "utf8");
const queueSource = fs.readFileSync(path.join(root, "src/mcp_queue.js"), "utf8");
const startSource = fs.readFileSync(path.join(root, "start.js"), "utf8");
if (!toolsModule.HANDLERS.ms365) throw new Error("Outlook MCP handler missing");
if (!parserSource.includes('"ms365"')) throw new Error("Outlook MCP tool parser missing");
if (queueSource.includes("this.timer.unref")) throw new Error("MCP worker queue must keep the worker process alive");
if (!queueSource.includes("DEVICE_TASK_JSON:") || !queueSource.includes("MILLS_WORKER_TYPE") || !queueSource.includes("/runner/next?worker=") || !queueSource.includes("worker_id") || !queueSource.includes("workerId") || !queueSource.includes("process.pid") || !queueSource.includes("prompt.setActiveAgent(userId, agentName)") || !queueSource.includes('require("./prompt")')) throw new Error("device jobs must be assigned to a unique runner instance");
const deviceSource = fs.readFileSync(path.join(root, "src/device_tools.js"), "utf8");
if (!deviceSource.includes("sendPhoto") || !deviceSource.includes("assigned_worker")) throw new Error("device screenshot delivery or worker routing is missing");
if (!queueSource.includes("mcp-${operator}") || queueSource.includes("mcp:${operator}")) throw new Error("MCP worker identity must be safe for Windows paths");
const configSource = fs.readFileSync(path.join(root, "src/config.js"), "utf8");
if (!configSource.includes("mcp[:-]")) throw new Error("MCP worker admin scope must support Windows-safe IDs");
if (!startSource.includes("Promise.allSettled(targets.map")) throw new Error("Both must fan out to independent agents");
if (!startSource.includes('telegramUserId + ":tg:" + botName')) throw new Error("Telegram agent state is not isolated");
if (!startSource.includes("getAgentClient(botName)")) throw new Error("Telegram model clients are not isolated");
if (!startSource.includes("qwen3-vl:4b-instruct") || !startSource.includes("fallbackClient")) throw new Error("Favour local brain or remote fallback missing");
const agentSource = fs.readFileSync(path.join(root, "src/agent.js"), "utf8");
if (!agentSource.includes("daily limit|quota exceeded|insufficient quota|rate.?limit") || !agentSource.includes("providerUnavailable") || !agentSource.includes("Switching to ")) throw new Error("daily quota and HTTP 429 errors must trigger the backup model");
if (!startSource.includes("describeImage") || !fs.readFileSync(path.join(root, "src/agent.js"), "utf8").includes("this.client.describeImage")) throw new Error("Local vision path for app screenshots is missing");

if (!startSource.includes("us-catering-booking-platforms.json")) throw new Error("Catering research directory is not seeded into the operator workspace");

console.log("Mills tests passed:''', "Outlook MCP regression tests")

print("Applied independent Mills/Favour Telegram routing, state isolation, and Outlook MCP bridge.")

toolcalls_path = root / "src/toolcalls.js"
toolcalls_source = toolcalls_path.read_text()
repair_start = toolcalls_source.index("const REPAIR_PROMPT =")
repair_end = toolcalls_source.index("const NUDGE_PROMPT =", repair_start)
repair_replacement = '''const REPAIR_PROMPT =
  "The previous tool call could not be parsed. No tool ran. Read the original task and tool manual; choose the correct tool, then return one valid JSON object with a name and arguments. Do not default to run_shell unless it is actually required. No prose, XML, DSML, or invented commands.";

'''
toolcalls_path.write_text(toolcalls_source[:repair_start] + repair_replacement + toolcalls_source[repair_end:])


# Reliability, visible progress, and Telegram update de-duplication.
replace_once("src/client.js", """temperature: 0.6,""", """temperature: this.temperature ?? 0.6,""", "allow deterministic per-agent model temperature");

replace_once("src/agent.js", """              const text = await vision.describeViaSession(this.client, full);
""", """              const text = typeof this.client.describeImage === "function"
                ? await this.client.describeImage(full, "Describe this screenshot accurately. Read visible text and identify buttons, fields, menus and their approximate positions.")
                : await vision.describeViaSession(this.client, full);
""", "use local vision model for screenshots when available")

replace_once("src/agent.js", "const MAX_REPAIRS = 1;", "const MAX_REPAIRS = 2;", "two-pass tool-call repair")

replace_once("src/agent.js", """    let repairs = 0;
    const files = [];
""", """    let repairs = 0;
    let usedRemoteFallback = false;
    this.progressSeen = new Set();
    const files = [];
""", "per-turn progress and fallback state")
replace_once("src/agent.js", """    let repairs = 0;
    let usedRemoteFallback = false;
""", """    let repairs = 0;
    const maxRepairs = 1;
    let usedRemoteFallback = false;
""", "fall back quickly when Favour tool formatting fails")


replace_once("src/agent.js", """        const gaveUp = toolcalls.looksLikeAttempt(reply) && repairs >= MAX_REPAIRS;
""", """        const gaveUp = (toolcalls.looksLikeAttempt(reply) || toolcalls.stalling(reply)) && repairs >= MAX_REPAIRS;
""", "recognise repeated model stalling for fallback")
replace_once("src/agent.js", "repairs >= MAX_REPAIRS", "repairs >= maxRepairs", "use per-agent repair budget for fallback");

replace_once("src/agent.js", """        const answer = gaveUp
          ? "Couldn't get a clean command out of that one — the model kept replying in a format I can't run. Try rephrasing, or ask again."
          : toolcalls.strip(reply) || reply;
""", """        if (gaveUp && !usedRemoteFallback && this.client && this.client.fallbackClient) {
          usedRemoteFallback = true;
          this.state.history.push({ role: "assistant", content: "[Invalid local-model tool-call formatting omitted. No command was executed. Switching to the independent backup model for this task.]" });
          this.client = this.client.fallbackClient;
          repairs = 0;
          pending = "The local model could not format a valid tool call. Retry the original task now using the available tool manual. Return a single valid fenced tool_call JSON block when a tool is needed. Do not repeat invalid syntax.";
          this.save();
          continue;
        }
        const answer = gaveUp
          ? (usedRemoteFallback
            ? "Favour and its backup model could not produce a valid command. No command was executed. Send continue to retry from the last completed step."
            : "The model could not produce a valid command after two repairs. No command was executed. Send continue to retry from the last completed step.")
          : toolcalls.strip(reply) || reply;
""", "fallback to second brain after invalid local tool calls")

\n\n# Direct Telegram/WhatsApp turns must recover inside Agent.turn itself.
# The queue worker has an outer resume loop, but the direct Telegram path does not.
replace_once("src/agent.js", """  save() {
    stateStore.save(this.userId, this.state);
  }
""", """  save() {
    stateStore.save(this.userId, this.state);
  }

  async resumePausedTurn(refFileIds = null, reason = "") {
    this.autoContinueDepth = Number(this.autoContinueDepth || 0);
    const transportFailure = /request failed|auth failed|quota|rate.?limit|429/i.test(String(reason || ""));
    const maxAttempts = transportFailure ? 3 : 8;
    if (this.autoContinueDepth >= maxAttempts || !this.state.active_task) return null;
    this.autoContinueDepth += 1;
    this.state.active_task.status = "running";
    this.state.active_task.updated_at = Date.now();
    this.state.active_task.last_pause_reason = String(reason || "").slice(0, 500);
    this.save();
    if (this.autoContinueDepth === 1) {
      try { await this.out("The connection interrupted a step. I have saved the checkpoint and am retrying with the available backup."); } catch {}
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(5000, this.autoContinueDepth * 1200)));
    try {
      return await this.turn("continue", refFileIds);
    } finally {
      if (!this.state.active_task) this.autoContinueDepth = 0;
    }
  }
""", "automatically resume direct Telegram pauses")

replace_once("src/agent.js", """        if (!usedRemoteFallback && this.client && this.client.fallbackClient) {
          usedRemoteFallback = true;
""", """        if (!usedRemoteFallback && !(this.state.active_task && this.state.active_task.fallback_used) && this.client && this.client.fallbackClient) {
          usedRemoteFallback = true;
          if (this.state.active_task) this.state.active_task.fallback_used = true;
""", "prevent backup model fallback loops across resume attempts")

replace_once("src/agent.js", """        return { text: reply, files };\n""", """        const recovered = await this.resumePausedTurn(refs, reply);\n        if (recovered) return recovered;\n        const friendly = /^request failed/i.test(reply)\n          ? "The connection paused before the next step. Your completed work is saved. Send continue and I'll resume from the checkpoint."\n          : reply;\n        return { text: friendly, files };\n""", "automatically recover model transport failures")

replace_once("src/agent.js", """        this.state.history.push({ role: "assistant", content: gaveUp ? toolcalls.strip(reply) : answer });\n        this.save();\n        return { text: answer, files };\n""", """        const modelPaused = /connection paused before the next step|send continue.*resume from the checkpoint|saved (?:the )?completed work and paused|paused before the next action/i.test(answer);\n        this.state.history.push({ role: "assistant", content: gaveUp ? toolcalls.strip(reply) : answer });\n        if ((gaveUp || modelPaused) && this.state.active_task) { this.state.active_task.status = "paused"; this.state.active_task.updated_at = Date.now(); }\n        else this.state.active_task = null;\n        this.save();\n        if (gaveUp || modelPaused) {\n          const recovered = await this.resumePausedTurn(refs, answer);\n          if (recovered) return recovered;\n        }\n        return { text: answer, files };\n""", "automatically recover model-generated pause replies")

replace_once("tests/run.js", """  if (!resumed.text.includes("complete") || checkpointState.ensureSession(checkpointUser).active_task) throw new Error("resumed task did not clear its checkpoint after completion");
""", """  if (!resumed.text.includes("complete") || checkpointState.ensureSession(checkpointUser).active_task) throw new Error("resumed task did not clear its checkpoint after completion");

  const transportUser = "transport-auto-resume-test";
  const transportState = checkpointState.ensureSession(transportUser);
  transportState.active_task = { prompt: "Complete a harmless test task", status: "paused", started_at: Date.now() };
  checkpointState.save(transportUser, transportState);
  let transportCalls = 0;
  const transportAgent = new Agent({ ask: async () => {
    transportCalls += 1;
    if (transportCalls === 1) return { text: "request failed: simulated temporary disconnect", sessionId: null, parentMessageId: null };
    return { text: "Task completed after automatic recovery.", sessionId: "transport-recovered", parentMessageId: null, fresh: true };
  } }, transportUser);
  const transportResult = await transportAgent.turn("continue");
  if (transportCalls < 2 || !transportResult.text.includes("automatic recovery") || checkpointState.ensureSession(transportUser).active_task) throw new Error("temporary transport pause did not automatically resume");

  const phraseUser = "model-pause-auto-resume-test";
  const phraseState = checkpointState.ensureSession(phraseUser);
  phraseState.active_task = { prompt: "Complete a second harmless test task", status: "paused", started_at: Date.now() };
  checkpointState.save(phraseUser, phraseState);
  let phraseCalls = 0;
  const phraseAgent = new Agent({ ask: async () => {
    phraseCalls += 1;
    if (phraseCalls === 1) return { text: "The connection paused before the next step. Your completed work is saved. Send continue and I'll resume from the checkpoint.", sessionId: null, parentMessageId: null };
    return { text: "Second task completed after automatic recovery.", sessionId: "phrase-recovered", parentMessageId: null, fresh: true };
  } }, phraseUser);
  const phraseResult = await phraseAgent.turn("continue");
  if (phraseCalls < 2 || !phraseResult.text.includes("Second task completed") || checkpointState.ensureSession(phraseUser).active_task) throw new Error("model-generated pause phrase did not automatically resume");
""", "test direct Telegram auto-recovery for both transport and model pauses")

# Correctly place automatic continuation at the tool-call ceiling.
replace_once("src/agent.js", """        // Automatically chain bounded tool-call batches from the durable checkpoint.
    this.autoContinueDepth = Number(this.autoContinueDepth || 0);
    if (this.autoContinueDepth < 8 && this.state.active_task) {
      this.autoContinueDepth += 1;
      this.state.active_task.status = "running";
      this.state.active_task.updated_at = Date.now();
      this.save();
      try {
        const continued = await this.turn("continue", refFileIds);
        return { ...continued, text: continued.text || "I hit a snag, saved the checkpoint, and picked up from where I stopped." };
      } finally {
        if (!this.state.active_task) this.autoContinueDepth = 0;
      }
    }
    this.autoContinueDepth = 0;
    if (this.state.active_task) { this.state.active_task.status = "paused"; this.state.active_task.updated_at = Date.now(); }
""", """        if (this.state.active_task) { this.state.active_task.status = "paused"; this.state.active_task.updated_at = Date.now(); }
""", "move auto-continue away from transport failure branch")

replace_once("src/agent.js", """    this.save();
    return {
      text:
        "hit the tool-call ceiling before I got to an answer. " +
        "say continue and I'll pick it up from here.",
      files,
    };
""", """    if (this.state.active_task && Number(this.autoContinueDepth || 0) < 8) {
      this.autoContinueDepth = Number(this.autoContinueDepth || 0) + 1;
      this.state.active_task.status = "running";
      this.state.active_task.updated_at = Date.now();
      this.save();
      try {
        const continued = await this.turn("continue", refFileIds);
        return { ...continued, text: continued.text || "I hit the tool-call ceiling, saved the checkpoint, and continued automatically." };
      } finally {
        if (!this.state.active_task) this.autoContinueDepth = 0;
      }
    }
    if (this.state.active_task) {
      this.state.active_task.status = "paused";
      this.state.active_task.updated_at = Date.now();
    }
    this.save();
    return { text: "I reached the tool-call ceiling. Your progress is saved; send continue and I'll resume from the checkpoint.", files };
""", "automatically continue after tool-call ceiling")


replace_once("tests/run.js", """  if (phraseCalls < 2 || !phraseResult.text.includes("Second task completed") || checkpointState.ensureSession(phraseUser).active_task) throw new Error("model-generated pause phrase did not automatically resume");
""", """  if (phraseCalls < 2 || !phraseResult.text.includes("Second task completed") || checkpointState.ensureSession(phraseUser).active_task) throw new Error("model-generated pause phrase did not automatically resume");

  const patchedAgentSource = fs.readFileSync(path.join(root, "src/agent.js"), "utf8");
  const ceilingMarker = patchedAgentSource.indexOf("I reached the tool-call ceiling.");
  const ceilingRecovery = patchedAgentSource.lastIndexOf('this.turn("continue", refFileIds)', ceilingMarker);
  const providerMarker = patchedAgentSource.indexOf("if (providerUnavailable)");
  if (ceilingMarker < 0 || ceilingRecovery < providerMarker) throw new Error("tool-call ceiling recovery is not placed at the end of Agent.turn");

  const ceilingUser = "tool-ceiling-auto-resume-test";
  const ceilingState = checkpointState.ensureSession(ceilingUser);
  ceilingState.active_task = { prompt: "Run a harmless test loop", status: "running", started_at: Date.now() };
  checkpointState.save(ceilingUser, ceilingState);
  let ceilingCalls = 0;
  const originalToolRun = toolsModule.run;
  toolsModule.run = async () => "Mock action completed.";
  let ceilingResult;
  try {
    const ceilingAgent = new Agent({ ask: async () => {
      ceilingCalls += 1;
      if (ceilingCalls <= 25) {
        const fence = String.fromCharCode(96).repeat(3);
        return { text: fence + "tool_call\\n" + JSON.stringify({ name: "memory", arguments: { action: "read" } }) + "\\n" + fence, sessionId: "ceiling-test", parentMessageId: null, fresh: ceilingCalls === 1 };
      }
      return { text: "Task completed after tool-call ceiling recovery.", sessionId: "ceiling-test", parentMessageId: null, fresh: false };
    } }, ceilingUser);
    ceilingResult = await ceilingAgent.turn("Run a harmless test loop");
  } finally {
    toolsModule.run = originalToolRun;
  }
  if (ceilingCalls < 26 || !String(ceilingResult && ceilingResult.text || "").includes("ceiling recovery") || checkpointState.ensureSession(ceilingUser).active_task) throw new Error("Agent did not continue after its tool-call ceiling");
""", "test long task continuation after tool-call ceiling")



# Final Telegram reliability corrections: preserve the original repair budget and
# expose a persistent reply keyboard. Reply-keyboard buttons arrive as messages,
# so the existing single getUpdates poller remains the only update consumer.
agent_path = root / "src/agent.js"
agent_source = agent_path.read_text()
agent_source = agent_source.replace("const MAX_REPAIRS = 1;", "const MAX_REPAIRS = 2;")
agent_path.write_text(agent_source)

tests_path = root / "tests/run.js"
tests_source = tests_path.read_text()
tests_source = tests_source.replace(
    'if (!patchedAgent.includes("this.autoContinueDepth < 8")) throw new Error("long-task continuation budget missing");',
    'if (!patchedAgent.includes("Number(this.autoContinueDepth || 0) < 8")) throw new Error("long-task continuation budget missing");'
)
tests_path.write_text(tests_source)

replace_once("src/telegram.js", '  async handle(update) {', '''
  async sendMenu(chatId) {
    return this.sendText(chatId,
      "Mills control panel\\nChoose an action below, or type a normal message to chat.",
      {
        reply_markup: {
          keyboard: [
            [{ text: "📊 Status" }, { text: "❓ Help" }],
            [{ text: "🧠 Mills" }, { text: "✨ Favour" }],
            [{ text: "🤝 Both" }, { text: "⏭ Continue" }],
            [{ text: "🔗 Pair WhatsApp" }, { text: "📈 Stats" }],
            [{ text: "👥 Users" }, { text: "🔄 Restart" }],
            [{ text: "⌨️ Hide keyboard" }]
          ],
          resize_keyboard: true,
          is_persistent: true,
          input_field_placeholder: "Message Mills or choose a button"
        }
      }
    );
  }

  async handle(update) {''', "add persistent Telegram control keyboard")

replace_once("src/telegram.js", '    const text = (message.text || message.caption || "").trim();', '''
    const rawText = (message.text || message.caption || "").trim();
    const keyboardRoutes = {
      "📊 Status": "/status",
      "❓ Help": "/help",
      "🧠 Mills": "Mills:",
      "✨ Favour": "Favour:",
      "🤝 Both": "Both:",
      "⏭ Continue": "continue",
      "🔗 Pair WhatsApp": "/pair",
      "📈 Stats": "/stats",
      "👥 Users": "/users",
      "🔄 Restart": "/restart",
      "⌨️ Hide keyboard": "/hidekeyboard"
    };
    const text = keyboardRoutes[rawText] || rawText;
    if (text === "/start" || text === "/menu") {
      await this.sendMenu(chatId);
      return;
    }
    if (text === "/hidekeyboard") {
      await this.sendText(chatId, "Keyboard hidden. Send /menu to bring it back.", {
        reply_markup: { remove_keyboard: true }
      });
      return;
    }''', "route Telegram keyboard buttons to existing controls and agents")

tests_path.write_text(tests_path.read_text() + '''
const telegramKeyboardSource = fs.readFileSync(path.join(root, "src/telegram.js"), "utf8");
if (!telegramKeyboardSource.includes("sendMenu") || !telegramKeyboardSource.includes("keyboardRoutes") || !telegramKeyboardSource.includes("reply_markup")) throw new Error("persistent Telegram reply keyboard or message routing is missing");
''')


# Operator-controlled task cancellation.
replace_once("src/agent.js", """    this.progress = typeof opts.progress === "function" ? opts.progress : null;
    this.state = stateStore.ensureSession(userId);
""", """    this.progress = typeof opts.progress === "function" ? opts.progress : null;
    this.cancelToken = opts.cancelToken || { cancelled: false };
    this.state = stateStore.ensureSession(userId);
""", "wire per-task cancellation token")

replace_once("src/agent.js", """  async resumePausedTurn(refFileIds = null, reason = "") {
""", """  finishCancelled(files = []) {
    this.state.pending_tool = null;
    this.state.active_task = null;
    this.state.history.push({ role: "assistant", content: "[Task stopped by the operator at a safe checkpoint.]" });
    this.save();
    return { text: "Stopped. I won't start any more steps for that task.", files };
  }

  async resumePausedTurn(refFileIds = null, reason = "") {
""", "add safe task cancellation completion")

replace_once("src/agent.js", """    const requested = String(message || "").trim();
    const resumeRequested = /^(?:continue|resume|keep going|retry)\\.?$/i.test(requested);
""", """    const requested = String(message || "").trim();
    if (this.cancelToken && this.cancelToken.cancelled) return this.finishCancelled([]);
    const resumeRequested = /^(?:continue|resume|keep going|retry)\\.?$/i.test(requested);
""", "honour cancellation before starting a turn")

replace_once("src/agent.js", """      let result;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
""", """      if (this.cancelToken && this.cancelToken.cancelled) return this.finishCancelled(files);
      let result;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
""", "honour cancellation before each model request")

replace_once("src/agent.js", """      const reply = result.text || "";
""", """      if (this.cancelToken && this.cancelToken.cancelled) return this.finishCancelled(files);
      const reply = result.text || "";
""", "honour cancellation after model response before tools")

replace_once("src/agent.js", """      for (const call of calls) {
        let output;
""", """      for (const call of calls) {
        if (this.cancelToken && this.cancelToken.cancelled) return this.finishCancelled(files);
        let output;
""", "prevent subsequent tool calls after stop")

replace_once("start.js", """      const runningTask = this.activeTelegramTasks && this.activeTelegramTasks.get(userId);
      const incoming = String(messageText || "").trim();
      const statusRequest = /^(?:status|progress|what are you doing|what are you working on|are you busy|task status|any update)\\??$/i.test(incoming);
""", """      const runningTask = this.activeTelegramTasks && this.activeTelegramTasks.get(userId);
      const incoming = String(messageText || "").trim();
      const stopRequest = /^(?:\\/?)(?:stop|cancel|abort|halt)(?:\\s+(?:task|job|work))?[.!]?$/i.test(incoming);
      if (runningTask && stopRequest) {
        if (runningTask.cancelToken) runningTask.cancelToken.cancelled = true;
        runningTask.status = "cancelling";
        await telegram.sendText(chatId, "🛑 Stop requested. I'll let the current non-interruptible tool finish safely, then stop before starting another action.");
        return;
      }
      const statusRequest = /^(?:status|progress|what are you doing|what are you working on|are you busy|task status|any update)\\??$/i.test(incoming);
""", "handle Telegram stop commands before queueing new work")

replace_once("start.js", """        this.activeTelegramTasks.set(userId, {
          agent: botName,
          task: String(messageText || "ongoing task").slice(0, 220),
          started_at: Date.now()
        });
""", """        this.activeTelegramTasks.set(userId, {
          agent: botName,
          task: String(messageText || "ongoing task").slice(0, 220),
          started_at: Date.now(),
          status: "running",
          cancelToken: { cancelled: false }
        });
""", "create cancellable Telegram task record")

replace_once("start.js", """        const agent = new Agent(this.getAgentClient(botName), userId, {
          takeSteer: () => this.takeSteer(userId),
""", """        const agent = new Agent(this.getAgentClient(botName), userId, {
          cancelToken: this.activeTelegramTasks.get(userId)?.cancelToken,
          takeSteer: () => this.takeSteer(userId),
""", "connect Telegram stop control to Agent")

replace_once("src/telegram.js", """            [{ text: "🤝 Both" }, { text: "⏭ Continue" }],
""", """            [{ text: "🤝 Both" }, { text: "⏭ Continue" }, { text: "🛑 Stop" }],
""", "add one-tap Telegram stop button")

replace_once("src/telegram.js", """      "⏭ Continue": "continue",
""", """      "⏭ Continue": "continue",
      "🛑 Stop": "/stop",
""", "route Telegram stop button")

replace_once("tests/run.js", """if (!telegramHandler.includes("queued this new request")) throw new Error("heavy Telegram requests must be queued behind active work");
""", """if (!telegramHandler.includes("queued this new request")) throw new Error("heavy Telegram requests must be queued behind active work");
if (!telegramHandler.includes("stopRequest") || !telegramHandler.includes("cancelToken")) throw new Error("Telegram stop command is not connected to active tasks");
const cancellationSource = fs.readFileSync(path.join(root, "src/agent.js"), "utf8");
if (!cancellationSource.includes("finishCancelled") || !cancellationSource.includes("this.cancelToken.cancelled")) throw new Error("Agent safe cancellation checks are missing");
""", "test operator cancellation wiring")

system_prompt_path = root / "prompts/system_prompt.txt"
system_prompt = system_prompt_path.read_text()
if "## continuous improvement and skill learning" not in system_prompt:
    system_prompt_path.write_text(system_prompt.rstrip() + """

## continuous improvement and skill learning
For each task, use a plan, execute, verify, report loop. For multi-step work, save a concise checkpoint after each meaningful milestone and verify side effects before repeating them. If a tool or provider fails, diagnose it, retry with a different method when appropriate, and preserve completed work. Do not repeat the same failed action indefinitely.

When a capability is missing, inspect the available tool manual and discover the relevant connector, API, package, or documented integration before asking the operator. Ask only when credentials, device approval, payment, irreversible changes, or an essential preference is genuinely required. Never claim a tool is installed or connected until a real health check succeeds.

When the operator says stop, cancel, abort, or halt, stop at the next safe boundary and do not begin another tool action. Tell the operator if one currently running external action could not be interrupted immediately.

For Both tasks, Mills is the coordinator: divide the work into independent assignments, send Favour a concrete work package, wait for its findings, compare evidence, and have the other agent independently review the result. Avoid duplicate work unless an independent check is useful.

After completing a substantial task, extract only reusable operational lessons (successful tool choice, verified workflow, recurring failure and fix) and save them through the memory tool. Never store credentials, private messages, or one-off sensitive data as learned memory. Reuse verified lessons on future tasks and revise them when new evidence contradicts them.
""", encoding="utf-8")

# Persist active task state on every real Agent turn so recovery has a checkpoint.
agent_path = root / "src/agent.js"
agent_source = agent_path.read_text()
active_marker = "    const rounds = config.maxRounds(this.userId);"
active_guard = 'this.state.active_task = { prompt: String(message || "").slice(0, 1200)'
if active_guard not in agent_source:
    if active_marker not in agent_source:
        raise SystemExit("persist active task state: source anchor not found")
    active_insert = active_marker + "\\n    if (!this.state.active_task) {\\n      this.state.active_task = { prompt: String(message || \\"\\").slice(0, 1200), status: \\"running\\", started_at: Date.now(), updated_at: Date.now(), fallback_used: false };\\n    } else {\\n      this.state.active_task.status = \\"running\\";\\n      this.state.active_task.updated_at = Date.now();\\n    }\\n    this.save();"
    agent_source = agent_source.replace(active_marker, active_insert, 1)
    agent_path.write_text(agent_source)
