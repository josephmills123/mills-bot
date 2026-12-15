"use strict";
(async () => {
  const base = String(process.env.MCP_URL || "").replace(/\/+$/, "");
  const token = String(process.env.MCP_TOKEN || "");
  if (!base || !token) throw new Error("MCP_URL or MCP_TOKEN secret is missing");
  console.log("Testing MCP host:", new URL(base).host);
  console.log("Using the direct Workers endpoint to avoid the custom-domain challenge.");
  const health = await fetch(base + "/health", { headers: { accept: "application/json" } });
  if (!health.ok) throw new Error("MCP health check returned HTTP " + health.status + " (CF-Ray " + (health.headers.get("cf-ray") || "none") + "): " + (await health.text()).slice(0, 300));
  const healthBody = await health.json();
  if (!healthBody.ok || healthBody.service !== "mills-favour-mcp") throw new Error("Unexpected MCP health response: " + JSON.stringify(healthBody));
  console.log("MCP HEALTH OK: " + healthBody.service);
  const response = await fetch(base + "/mcp", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "mills-device-validation", version: "1.0.0" } }
    })
  });
  if (!response.ok) throw new Error("Authenticated MCP initialize returned HTTP " + response.status + ": " + (await response.text()).slice(0, 300));
  const body = await response.json();
  if (body.error || body.result?.serverInfo?.name !== "mills-favour-mcp") throw new Error("MCP initialize failed: " + JSON.stringify(body));
  console.log("MCP AUTHENTICATION + INITIALIZATION OK");
})().catch((error) => { console.error(error); process.exitCode = 1; });
