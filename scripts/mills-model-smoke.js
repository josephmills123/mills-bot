"use strict";

(async () => {
  const key = String(process.env.DEEPSEEK_API_KEY || "").trim();
  const base = String(process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com").replace(/\\/+$/, "");
  const model = String(process.env.DEEPSEEK_MODEL || "deepseek-chat").trim();
  if (!key) throw new Error("Mills remote model is not configured: DEEPSEEK_API_KEY secret is missing");
  if (!/^https:\\/\\//i.test(base)) throw new Error("DEEPSEEK_BASE_URL must be an HTTPS URL");

  const payload = {
    messages: [
      { role: "system", content: "You are Mills. Reply with exactly the word READY." },
      { role: "user", content: "Run a connection check. Reply READY." }
    ],
    temperature: 0,
    max_tokens: 24,
    stream: false
  };

  let remoteFailure = null;
  try {
    const response = await fetch(base + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + key, "content-type": "application/json" },
      body: JSON.stringify({ ...payload, model }),
      signal: AbortSignal.timeout(90000)
    });
    const raw = await response.text();
    if (response.ok) {
      let data;
      try { data = JSON.parse(raw); } catch { throw new Error("Mills remote model returned invalid JSON"); }
      const answer = data.choices?.[0]?.message?.content;
      if (typeof answer !== "string" || !answer.trim()) throw new Error("Mills remote model returned an empty completion");
      console.log("MILLS REMOTE MODEL READY:", model);
      console.log("MILLS API AUTHENTICATION + CHAT COMPLETION VERIFIED");
      return;
    }
    if ([401, 403].includes(response.status)) {
      throw new Error("Mills remote model authentication/permission failed with HTTP " + response.status + ": " + raw.slice(0, 500));
    }
    remoteFailure = new Error("Mills remote model returned HTTP " + response.status + " from " + new URL(base).host + ": " + raw.slice(0, 500));
  } catch (error) {
    const message = String(error && error.message || error);
    if (/authentication\\/permission failed/.test(message)) throw error;
    remoteFailure = error;
  }

  console.warn("MILLS REMOTE MODEL UNAVAILABLE; checking local Qwen fallback:", String(remoteFailure && remoteFailure.message || remoteFailure).slice(0, 500));
  const localBase = String(process.env.FAVOUR_LOCAL_BASE_URL || "http://127.0.0.1:11434/v1").replace(/\\/+$/, "");
  const localModel = String(process.env.FAVOUR_LOCAL_MODEL || "qwen3-vl:4b-instruct").trim();
  const localResponse = await fetch(localBase + "/chat/completions", {
    method: "POST",
    headers: { authorization: "Bearer " + String(process.env.FAVOUR_LOCAL_API_KEY || "ollama"), "content-type": "application/json" },
    body: JSON.stringify({ ...payload, model: localModel }),
    signal: AbortSignal.timeout(180000)
  });
  const localRaw = await localResponse.text();
  if (!localResponse.ok) throw new Error("Mills local fallback returned HTTP " + localResponse.status + ": " + localRaw.slice(0, 500));
  let localData;
  try { localData = JSON.parse(localRaw); } catch { throw new Error("Mills local fallback returned invalid JSON"); }
  const localAnswer = localData.choices?.[0]?.message?.content;
  if (typeof localAnswer !== "string" || !/READY/i.test(localAnswer)) throw new Error("Mills local fallback did not return the expected smoke-test response");
  console.log("MILLS LOCAL QWEN FALLBACK VERIFIED:", localModel);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
