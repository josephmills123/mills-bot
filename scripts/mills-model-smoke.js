"use strict";

(async () => {
  const key = String(process.env.DEEPSEEK_API_KEY || "").trim();
  const base = String(process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\\/+$/, "");
  const model = String(process.env.DEEPSEEK_MODEL || "deepseek-chat").trim();
  if (!key) throw new Error("Mills remote model is not configured: DEEPSEEK_API_KEY secret is missing");
  if (!/^https:\/\//i.test(base)) throw new Error("DEEPSEEK_BASE_URL must be an HTTPS URL");

  const response = await fetch(base + "/chat/completions", {
    method: "POST",
    headers: {
      authorization: "Bearer " + key,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: "You are Mills. Reply with exactly the word READY." },
        { role: "user", content: "Run a connection check. Reply READY." }
      ],
      temperature: 0,
      max_tokens: 16,
      stream: false
    }),
    signal: AbortSignal.timeout(45000)
  });

  const raw = await response.text();
  if (!response.ok) {
    throw new Error("Mills remote model returned HTTP " + response.status + " from " + new URL(base).host + ": " + raw.slice(0, 600));
  }

  let data;
  try { data = JSON.parse(raw); } catch { throw new Error("Mills remote model returned invalid JSON"); }
  const answer = data.choices?.[0]?.message?.content;
  if (typeof answer !== "string" || !answer.trim()) throw new Error("Mills remote model returned an empty completion");
  console.log("MILLS REMOTE MODEL READY:", model);
  console.log("MILLS API AUTHENTICATION + CHAT COMPLETION VERIFIED");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
