"use strict";
const toolcalls = require("../src/toolcalls");

(async () => {
  const response = await fetch("http://127.0.0.1:11434/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer ollama" },
    body: JSON.stringify({
      model: process.env.FAVOUR_LOCAL_MODEL || "huihui_ai/qwen3-vl-abliterated:4b-instruct",
      temperature: 0,
      max_tokens: 128,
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
  console.log("FAVOUR LOCAL MODEL READY: huihui_ai/qwen3-vl-abliterated:4b-instruct");
  console.log("FAVOUR TOOL-CALL FORMAT VERIFIED: list_files");

  const imageResponse = await fetch("http://127.0.0.1:11434/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: process.env.FAVOUR_LOCAL_MODEL || "huihui_ai/qwen3-vl-abliterated:4b-instruct",
      stream: false,
      think: false,
      options: { temperature: 0, num_predict: 32 },
      messages: [{
        role: "user",
        content: "What color is the square? Answer with the color only.",
        images: ["/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCABAAEADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAUH/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AnwEZpIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/9k="]
      }]
    }),
    signal: AbortSignal.timeout(180000)
  });
  if (!imageResponse.ok) throw new Error("Favour local vision returned HTTP " + imageResponse.status + ": " + (await imageResponse.text()).slice(0, 500));
  const imageData = await imageResponse.json();
  const imageText = imageData.message?.content || "";
  if (!/red/i.test(imageText)) throw new Error("Favour local vision failed the red-square image test: " + imageText.slice(0, 500));
  console.log("FAVOUR LOCAL VISION VERIFIED: image input recognized");

})().catch((error) => { console.error(error); process.exitCode = 1; });
