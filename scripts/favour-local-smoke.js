"use strict";
const toolcalls = require("../src/toolcalls");

(async () => {
  const response = await fetch("http://127.0.0.1:11434/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer ollama" },
    body: JSON.stringify({
      model: process.env.FAVOUR_LOCAL_MODEL || "qwen3:4b-instruct",
      temperature: 0,
      max_tokens: 256,
      messages: [
        {
          role: "system",
          content: "You are Favour. For tool use, output exactly one fenced tool_call JSON block and nothing else. Never use XML or DSML."
        },
        { role: "user", content: "Use the list_files tool with an empty arguments object. Return the tool call now." }
      ]
    }),
    signal: AbortSignal.timeout(120000)
  });
  if (!response.ok) throw new Error("Favour local model returned HTTP " + response.status + ": " + (await response.text()).slice(0, 500));
  const data = await response.json();
  const answer = data.choices?.[0]?.message?.content;
  if (typeof answer !== "string" || !answer.trim()) throw new Error("Favour local model returned an empty answer");
  const calls = toolcalls.parse(answer);
  if (calls.length !== 1 || calls[0].name !== "list_files") {
    throw new Error("Favour local model failed the tool-call format test. Output: " + answer.slice(0, 1000));
  }
  console.log("FAVOUR LOCAL MODEL READY: qwen3:4b-instruct");
  console.log("FAVOUR TOOL-CALL FORMAT VERIFIED: list_files");
})().catch((error) => { console.error(error); process.exitCode = 1; });
