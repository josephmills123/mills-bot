"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const root = path.resolve(__dirname, "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mills-test-"));
const script = `
const prompt = require(${JSON.stringify(path.join(root, "src/prompt.js"))});
const config = require(${JSON.stringify(path.join(root, "src/config.js"))});
process.env.ADMIN_ID = "12345, 67890,45678";
if (!config.isAdmin("mcp:12345")) throw new Error("MCP operator admin scope missing");
if (!config.isAdmin("67890") || !config.isAdmin("45678")) throw new Error("comma-separated admin IDs missing");
if (config.isAdmin("99999")) throw new Error("unlisted user incorrectly has admin access");
for (const name of ["mills", "favour", "both"]) {
  prompt.setActiveAgent("test-user", name);
  const promptText = prompt.systemPrompt("test-user");
  if (prompt.activeAgent("test-user") !== name) throw new Error("active agent mismatch: " + name);
  if (name === "favour" && !promptText.includes("You are Favour")) throw new Error("Favour persona missing");
  if (name === "both" && !promptText.includes("Mills + Favour")) throw new Error("dual persona missing");
}
`;
const result = spawnSync(process.execPath, ["-e", script], { cwd: root, env: { ...process.env, VEX_DATA_DIR: tmp }, encoding: "utf8" });
fs.rmSync(tmp, { recursive: true, force: true });
if (result.status !== 0) { process.stderr.write(result.stderr || result.stdout); process.exit(result.status || 1); }
const workflow = fs.readFileSync(path.join(root, ".github/workflows/mills-session.yml"), "utf8");
const manual = fs.readFileSync(path.join(root, "prompts/tool_manual.txt"), "utf8");
const device = fs.readFileSync(path.join(root, "src/device_tools.js"), "utf8");
for (const target of ["browser", "android", "windows"]) {
  if (!workflow.includes(target)) throw new Error("workflow environment missing: " + target);
}
if (!device.includes("function android") || !device.includes("function windows")) throw new Error("device drivers missing");
if (!manual.includes('"name":"device"')) throw new Error("device tool instructions missing");
console.log("Mills tests passed: persona switching, dual mode, comma-separated admin IDs, isolated MCP admin scope, and browser/Android/Windows workflow wiring.");
