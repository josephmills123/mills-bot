"use strict";

const config = require("../src/config");
const tools = require("../src/tools");

async function run() {
  const user = "mills-shell-smoke";
  const windows = process.platform === "win32";
  const hostRoot = config.ROOT.replace(/'/g, "''");
  const command = windows
    ? "Write-Output MILLS_WINDOWS_WORKSPACE_SHELL_OK; (Get-Location).Path"
    : "printf 'MILLS_DOCKER_SANDBOX_OK\\n'; pwd; test -d /work && test \\"$HOME\\" = /work && test ! -e '" + hostRoot + "' && touch .mills-sandbox-test && test -f .mills-sandbox-test && rm .mills-sandbox-test && node -v >/dev/null && python3 --version >/dev/null && echo RUNTIMES_OK && curl -fsS --max-time 20 https://example.com/ >/dev/null && echo SANDBOX_NETWORK_OK";
  const result = String(await tools.run(user, { name: "run_shell", arguments: { command, timeout: 45000 } }));
  if (/^(?:error:|shell error:)/i.test(result)) throw new Error("workspace shell failed: " + result);
  if (windows) {
    if (!result.includes("MILLS_WINDOWS_WORKSPACE_SHELL_OK")) throw new Error("Windows workspace shell did not execute: " + result);
    console.log("WINDOWS_WORKSPACE_SHELL=PASS\\n" + result);
  } else {
    if (!result.includes("MILLS_DOCKER_SANDBOX_OK") || !result.includes("/work") || !result.includes("RUNTIMES_OK") || !result.includes("SANDBOX_NETWORK_OK")) {
      throw new Error("Docker workspace sandbox isolation/network check failed: " + result);
    }
    console.log("DOCKER_WORKSPACE_SANDBOX=PASS\\n" + result);
  }
}

run().catch((error) => {
  console.error("SHELL_SMOKE_FAILED: " + (error && error.stack || error));
  process.exitCode = 1;
});
