"use strict";

// Official DeepSeek API client (OpenAI-compatible /chat/completions).
//
// The API is stateless, so every call sends the whole transcript the agent
// built. `sessionId` is only a label the agent stores; there is no server-side
// chat to delete. Images and file uploads are not supported by this API.

class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ApiError";
    this.code = code;
  }
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Split "[System]: ...\n\n[User]: ..." into a system message and the rest, so
// the model treats the persona and tool manual as instructions.
function toMessages(content) {
  const text = String(content || "");
  if (text.startsWith("[System]: ")) {
    const m = /\n\n\[(User|Assistant|Tool)\]: /.exec(text);
    if (m) {
      return [
        { role: "system", content: text.slice("[System]: ".length, m.index) },
        { role: "user", content: text.slice(m.index + 2) },
      ];
    }
    return [{ role: "system", content: text.slice("[System]: ".length) }, { role: "user", content: "hi" }];
  }
  return [{ role: "user", content: text }];
}

class Client {
  constructor(auth) {
    if (!auth || !auth.apiKey) throw new ApiError("NO_CREDENTIALS", "missing DEEPSEEK_API_KEY");
    this.apiKey = auth.apiKey;
    this.baseUrl = auth.baseUrl || "https://api.deepseek.com";
    this.model = auth.model || "deepseek-chat";
    // This API takes text only: there is no image/file field to attach to.
    // Callers check this before telling the model it was sent a picture.
    this.supportsImages = false;
    // A reasoning model on a long tool-heavy turn can genuinely take minutes
    // to answer; cutting it off at 60s turned slow-but-working into a failure
    // the model then had to recover from mid-task. The retry loop still
    // bounds how long a truly dead request can hang, so this can be generous.
    this.timeoutMs = parseInt(process.env.MILLS_REQUEST_TIMEOUT_MS || "", 10) || 180000;
    this.headers = {};
  }

  async chat(messages) {
    const body = JSON.stringify({
      model: this.model,
      messages,
      temperature: 0.6,
      max_tokens: 8000,
      stream: false,
    });

    let lastErr = "unknown error";
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await fetch(`${this.baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.apiKey}`,
          },
          body,
          signal: controller.signal,
        });
        const raw = await res.text();
        if (res.status === 401) throw new ApiError("AUTH", "auth failed: DeepSeek rejected the API key (401). Check DEEPSEEK_API_KEY.");
        if (res.status === 402) throw new ApiError("AUTH", "auth failed: DeepSeek balance is empty (402). Top up the account.");
        if (res.status === 400 && /context.?length|too (many|long)/i.test(raw)) {
          throw new ApiError("CONTEXT", "context too long for this model");
        }
        if (RETRY_STATUS.has(res.status)) {
          lastErr = `HTTP ${res.status}`;
        } else if (!res.ok) {
          let detail = raw.slice(0, 200);
          try { detail = JSON.parse(raw).error.message || detail; } catch { /* keep raw */ }
          throw new ApiError("HTTP", `request failed: HTTP ${res.status} ${detail}`);
        } else {
          const data = JSON.parse(raw);
          const choice = data.choices && data.choices[0];
          const text = choice && choice.message && choice.message.content;
          if (typeof text !== "string") throw new ApiError("BAD", "request failed: empty response from DeepSeek");
          return text;
        }
      } catch (err) {
        if (err instanceof ApiError) throw err;
        lastErr = err.name === "AbortError" ? "timed out" : err.message;
      } finally {
        clearTimeout(timer);
      }
      if (attempt < 3) await sleep(attempt * 1500);
    }
    throw new ApiError("NET", `request failed: ${lastErr}`);
  }

  // agent.js contract: returns { text, sessionId, parentMessageId, fresh }.
  async ask(delta, full, sessionId, parentMessageId = null, refFileIds = null) {
    let content = String(full || delta || "");
    const d = String(delta || "");
    if (d && !content.includes(d)) {
      // Tool outputs are already in the transcript; only add the nudge.
      content += d.startsWith("[Tool result]")
        ? "\n\nContinue. Call another tool or answer."
        : `\n\n[User]: ${d}`;
    }

    const sid = sessionId || `api-${Date.now().toString(36)}`;
    try {
      const text = await this.chat(toMessages(content));
      return { text, sessionId: sid, parentMessageId: null, fresh: true };
    } catch (err) {
      if (err instanceof ApiError && err.code === "CONTEXT" && content.length > 4000) {
        // Keep the system block, drop everything except the last ~40% of
        // the conversation. One retry only: if it still doesn't fit, say so
        // plainly instead of trimming forever.
        try {
          const sysEnd = content.indexOf("\n\n[User]: ");
          const sys = sysEnd > -1 ? content.slice(0, sysEnd) : "";
          const rest = sysEnd > -1 ? content.slice(sysEnd) : content;
          const shrunk = sys + "\n\n[System]: (earlier turns dropped — context was too long)" + rest.slice(-Math.floor(rest.length * 0.4));
          const text = await this.chat(toMessages(shrunk));
          return { text, sessionId: sid, parentMessageId: null, fresh: true };
        } catch (err2) {
          const msg2 = err2 instanceof ApiError ? err2.message : `request failed: ${err2.message}`;
          return { text: `request failed: ${msg2} (even after trimming context)`, sessionId: sid, parentMessageId: null, fresh: true };
        }
      }
      const msg = err instanceof ApiError ? err.message : `request failed: ${err.message}`;
      return { text: msg, sessionId: sid, parentMessageId: null, fresh: true };
    }
  }

  // Kept so older callers (wipe, vision) fail soft instead of crashing.
  async newSession() { return `api-${Date.now().toString(36)}`; }
  async deleteSession() { return false; }
  async listSessions() { return []; }
  async powHeader() { throw new ApiError("UNSUPPORTED", "file/image upload is not supported by the DeepSeek API"); }
  async complete(prompt) { return { text: await this.chat(toMessages(prompt)) }; }
}

module.exports = { Client, ApiError };
