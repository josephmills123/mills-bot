"use strict";
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), 120000);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  try {
    let lastError = "";
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const response = await fetch("https://api.apisfreellm.com/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "free-ai", max_tokens: 80, messages: [{ role: "user", content: "Say hello in one short sentence." }] }),
          signal: controller.signal
        });
        const raw = await response.text();
        let data;
        try { data = JSON.parse(raw); } catch { data = { error: { message: raw.slice(0, 300) } }; }
        if (!response.ok) {
          const message = data.error?.message || ("HTTP " + response.status);
          if ((response.status === 503 || response.status === 429) && attempt < 3 && !/daily allowance/i.test(message)) {
            const retryAfter = Number(response.headers.get("retry-after")) || 0;
            await sleep(Math.max(2000, Math.min(5000, retryAfter * 1000 || attempt * 2000)));
            continue;
          }
          throw new Error("APIsFreeLLM returned HTTP " + response.status + ": " + message);
        }
        const answer = data.choices?.[0]?.message?.content;
        if (typeof answer !== "string" || !answer.trim()) throw new Error("APIsFreeLLM returned no choices[0].message.content");
        process.stdout.write("APISFREELLM_LIVE_TEST_PASS: " + answer.trim() + "\n");
        return;
      } catch (error) {
        lastError = String(error?.message || error);
        if (attempt < 3 && /fetch failed|timed out|ECONNRESET|EAI_AGAIN|503|429/i.test(lastError)) { await sleep(attempt * 2000); continue; }
        throw error;
      }
    }
    throw new Error(lastError || "APIsFreeLLM test failed");
  } finally { clearTimeout(timer); }
})().catch(error => { console.error("APISFREELLM_LIVE_TEST_FAIL:", error.message); process.exitCode = 1; });
