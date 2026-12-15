"use strict";
const toolcalls = require("../src/toolcalls");

(async () => {
  const response = await fetch("http://127.0.0.1:11434/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer ollama" },
    body: JSON.stringify({
      model: process.env.FAVOUR_LOCAL_MODEL || "qwen3-vl:4b-instruct",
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
  console.log("FAVOUR LOCAL MODEL READY: qwen3-vl:4b-instruct");
  console.log("FAVOUR TOOL-CALL FORMAT VERIFIED: list_files");

  const imageResponse = await fetch("http://127.0.0.1:11434/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: process.env.FAVOUR_LOCAL_MODEL || "qwen3-vl:4b-instruct",
      stream: false,
      messages: [{
        role: "user",
        content: "What color is the square? Answer with the color only.",
        images: ["/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCABAAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDzqiiivjj+kQooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD//2Q=="]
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
