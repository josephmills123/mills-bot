"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { execFileSync } = require("child_process");
const encoded = fs.readFileSync(path.join("patches", "mills-runtime.patch.gz.b64"), "utf8").trim();
const patchPath = path.join(os.tmpdir(), "mills-runtime.patch");
fs.writeFileSync(patchPath, zlib.gunzipSync(Buffer.from(encoded, "base64")));
execFileSync("git", ["apply", "--whitespace=nowarn", patchPath], { stdio: "inherit" });
for (const file of ["start.js", "src/model_switch.js", "src/mcp_queue.js", "prompts/system_prompt.txt"]) {
  if (!fs.existsSync(file)) throw new Error("Patched source missing: " + file);
}
const source = fs.readFileSync("start.js", "utf8");
if (!source.includes('config.env("MILLS_ROLE", "controller")') || !source.includes("switchModel(message.text")) {
  throw new Error("Mills runtime patch verification failed");
}
console.log("Mills runtime patch applied and verified.");
