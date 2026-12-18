"use strict";

const dns = require("node:dns").promises;

const targets = [
  "https://example.com/",
  "https://www.facebook.com/",
  "https://api.telegram.org/",
  "https://mills-favour-mcp.josephego95.workers.dev/health"
];
const proxyNames = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY"];

async function main() {
  console.log("NETWORK DIAGNOSTICS · " + process.platform + " · " + (process.env.MILLS_WORKER_TYPE || process.env.MILLS_ROLE || "unknown-worker"));
  for (const name of proxyNames) console.log(name + "=" + (process.env[name] ? "configured" : "not-set"));

  let reachable = 0;
  for (const url of targets) {
    const host = new URL(url).hostname;
    let addresses = [];
    try {
      addresses = (await dns.lookup(host, { all: true })).map((item) => item.address);
    } catch (error) {
      console.log("DNS FAIL " + host + " · " + error.code + " · " + error.message);
      continue;
    }
    console.log("DNS PASS " + host + " · " + addresses.join(", "));
    try {
      const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(12000) });
      reachable++;
      console.log("HTTPS REACHED " + host + " · HTTP " + response.status + " · final=" + new URL(response.url).hostname);
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      console.log("HTTPS FAIL " + host + " · " + (error.cause?.code || error.name || "ERROR") + " · " + String(error.message || error));
    }
  }

  console.log("HTTPS_ENDPOINTS_REACHED=" + reachable + "/" + targets.length);
  if (reachable === 0) {
    console.error("NETWORK READINESS FAILED: no independent HTTPS endpoint responded. Check DNS, outbound TCP/443, TLS, proxy and runner policy.");
    process.exitCode = 1;
  } else {
    console.log("NETWORK READINESS PASSED: outbound HTTPS is available from this runner.");
  }
}

main().catch((error) => {
  console.error("NETWORK DIAGNOSTICS CRASHED:", error?.stack || error);
  process.exitCode = 1;
});
