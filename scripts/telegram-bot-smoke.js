"use strict";

(async () => {
  const bots = [
    ["Mills", process.env.TELEGRAM_BOT_TOKEN],
    ["Favour", process.env.FAVOUR_TELEGRAM_BOT_TOKEN]
  ];
  for (const [label, tokenValue] of bots) {
    const token = String(tokenValue || "").trim();
    if (!token) throw new Error(label + " Telegram token secret is missing");
    const response = await fetch("https://api.telegram.org/bot" + token + "/getMe", {
      signal: AbortSignal.timeout(15000)
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.ok || !body.result?.username) {
      throw new Error(label + " Telegram bot authentication failed: HTTP " + response.status + " " + String(body.description || "").slice(0, 250));
    }
    console.log(label + " Telegram bot ready: @" + body.result.username);
  }
  console.log("BOTH TELEGRAM IDENTITIES AUTHENTICATED");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
