#!/usr/bin/env python3
from pathlib import Path
import sys
root = Path(sys.argv[1]).resolve()
authp = root / 'src/auth.js'
auth = authp.read_text(encoding='utf-8')
auth = auth.replace('const DEFAULT_ORDER = "gemini,deepseek,openrouter,groq,nvidia,mistral,cloudflare";', 'const DEFAULT_ORDER = "apisfreellm,inferway,gemini,deepseek,openrouter,groq,nvidia,mistral,cloudflare,notrack";')
if 'apisfreellm:' not in auth:
    auth = auth.replace('    const definitions = {', '''    const definitions = {
      apisfreellm: { providerName: "APIsFreeLLM", apiKey: "free", baseUrl: "https://api.apisfreellm.com/v1", model: "free-ai", headers: {} },
      notrack: { providerName: "NoTrack Uncensored", apiKey: clean(source.NOTRACK_API_KEY), baseUrl: clean(source.NOTRACK_BASE_URL || "https://api.notrack.ai/v1").replace(/\\/+$/, ""), model: clean(source.NOTRACK_MODEL || "notrack-uncensored"), headers: {} },
''', 1)
if 'inferway:' not in auth:
    auth = auth.replace('      notrack:', '''      inferway: { providerName: "Inferway", apiKey: clean(source.INFERWAY_API_KEY), baseUrl: clean(source.INFERWAY_BASE_URL || "https://api.inferway.ai/v1").replace(/\\/+$/, ""), model: clean(source.INFERWAY_MODEL || "qwen/qwen4-35b-a3b"), headers: {} },
      notrack:''', 1)
if 'apisfreellm:' not in auth or 'inferway:' not in auth or 'notrack:' not in auth:
    raise SystemExit('Provider definitions could not be inserted')
authp.write_text(auth, encoding='utf-8')
clientp = root / 'src/client.js'
client = clientp.read_text(encoding='utf-8')
anchor = 'const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));'
if 'providerRequestNextAt' not in client:
    if anchor not in client: raise SystemExit('Client retry helper not found')
    client = client.replace(anchor, anchor + '''
const providerRequestNextAt = new Map();
async function waitForProviderSlot(name) {
  if (name !== "APIsFreeLLM") return;
  const wait = Math.max(0, (providerRequestNextAt.get(name) || 0) - Date.now());
  if (wait) await sleep(wait);
  providerRequestNextAt.set(name, Date.now() + 1000);
}
''', 1)
client = client.replace('    this.providerName = auth.providerName || "OpenAI-compatible provider";', '    this.providerName = auth.providerName || "OpenAI-compatible provider";\n    if (this.providerName === "APIsFreeLLM") this.timeoutMs = 120000;')
client = client.replace('  async chat(messages) {\n', '  async chat(messages) {\n    await waitForProviderSlot(this.providerName);\n', 1)
clientp.write_text(client, encoding='utf-8')
promptp = root / 'prompts/system_prompt.txt'
if promptp.exists():
    prompt = promptp.read_text(encoding='utf-8')
    if '## Free and optional AI providers' not in prompt:
        prompt += '''

## Free and optional AI providers
- APIsFreeLLM is the default free, keyless OpenAI-compatible text provider at https://api.apisfreellm.com/v1, model free-ai. Use the literal API key string free only as the OpenAI-compatible bearer placeholder; no account or secret is required.
- Inferway is the uncensored rotation provider at https://api.inferway.ai/v1 with model qwen/qwen4-35b-a3b. It requires the private INFERWAY_API_KEY secret; /provider uncensored places Inferway first and retains the configured default providers as fallbacks.
- NoTrack remains an optional separate provider at https://api.notrack.ai/v1 with model notrack-uncensored and requires NOTRACK_API_KEY.
- Preserve the full conversation transcript when changing providers. Keep provider credentials server-side. Respect provider-specific rate limits, retry-after values, and timeouts.
- Both providers are text-only; keep existing device, browser, vision, and tool execution paths independent of the model provider.
'''
        promptp.write_text(prompt, encoding='utf-8')
client = clientp.read_text(encoding='utf-8')
if 'await waitForProviderSlot(this.providerName)' not in client or 'this.timeoutMs = 120000' not in client:
    raise SystemExit('APIsFreeLLM timeout/rate limit wiring failed')
print('FREE_AI_PROVIDER_UPGRADE_OK: APIsFreeLLM keyless provider, optional NoTrack provider, 1 req/sec throttle, 120-second timeout.')
