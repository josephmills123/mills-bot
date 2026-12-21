"use strict";
const fs=require("fs"),path=require("path"),root=process.env.GITHUB_WORKSPACE||process.cwd();
const read=p=>fs.readFileSync(path.join(root,p),"utf8");
const need=(p,re,msg)=>{if(!re.test(read(p)))throw new Error(msg)};
need("src/agent.js",/client\.describeImage\(existing/,"Screenshot must be inspected by the configured vision model");
need("src/agent.js",/freshSince - 1000/,"Stale screenshots must not be reused");
need("src/agent.js",/CURRENT SCREENSHOT VISUALLY INSPECTED/,"Vision observations must reach the next model turn");
need("start.js",/sendQueuedFiles\(chatId, userId, "telegram", telegram, activeTaskControl\.started_at\)/,"Telegram file delivery must be task-scoped");
need("start.js",/sendQueuedFiles\(message\.chatId, userId, "whatsapp", this\.telegram, turnStartedAt\)/,"WhatsApp file delivery must be turn-scoped");
need("start.js",/if \(delivered\)[\s\S]{0,100}unlinkSync\(full\)/,"Failed file sends must remain queued");
need("start.js",/callback_data: "model:" \+ name/,"Inline model buttons are missing");
need("start.js",/data\.startsWith\("model:"\)/,"Inline model callback handler is missing");
need("src/browser_tools.js", /existingVideos\\.has\\(name\\)/, "Old browser recordings must not be sent as the current recording");
need("prompts/system_prompt.txt", /research completion standard/, "Research tasks must use a completion and evidence-quality gate");
need("src/vision.js", /describeWithGemini/, "A real multimodal fallback must be available when local vision is offline");
(async () => {
  const os = require("os");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mills-vision-smoke-"));
  const file = path.join(tmp, "shot.png");
  fs.writeFileSync(file, Buffer.from("fake-image"));
  const oldFetch = global.fetch;
  process.env.GEMINI_API_KEY = "test-key";
  let sent = null;
  global.fetch = async (url, options) => {
    sent = { url, body: JSON.parse(options.body) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: "Verified visible login form." }] } }] }) };
  };
  try {
    const vision = require("../src/vision");
    const result = await vision.describeWithGemini(file, "Read this screenshot");
    if (!result.includes("Verified visible login form.")) throw new Error("Gemini vision response was not extracted");
    if (!sent.body.contents[0].parts.some(part => part.inline_data && part.inline_data.mime_type === "image/png")) throw new Error("Gemini request did not include screenshot bytes");
    console.log("Gemini vision fallback smoke passed.");
  } finally {
    global.fetch = oldFetch;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
console.log("Operational quality smoke passed.");
