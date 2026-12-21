"use strict";

// Image generation, editing and blending via the OmegaTech API. No API key: the endpoints are open. Three things, each on a different endpoint because the providers differ in what they can do: generate -> /api/ai/pollination2, which returns the bytes as a data URL edit -> /api/ai/Nanobana-extra, which wants a public URL blend -> /api/ai/nanobana-pro-v3, up to four images


const fs = require("fs");
const path = require("path");

const { request } = require("./http");

const BASE = "https://api.omegatech.app";
const GENERATE_URL = BASE + "/api/ai/pollination2";
const FREEIMAGE_URL = BASE + "/api/ai/freeimage";
const EDIT_URL = BASE + "/api/ai/Nanobana-extra";
const BLEND_URL = BASE + "/api/ai/nanobana-pro-v3";
const UPLOAD_URL = BASE + "/api/tools/Kappa-uploader";

const MODELS = [
  "flux", "flux-pro", "flux-realism", "flux-anime", "flux-3d", "flux-dev",
  "flux-schnell", "turbo", "kontext", "sana", "gptimage", "gptimage-large",
  "midijourney", "dall-e-3", "stable-diffusion", "stable-diffusion-xl",
  "dreamshaper", "anything-v5", "openjourney", "analog-diffusion",
];

const DEFAULT_MODEL = "flux";
const MAX_SIDE = 2048;
const TIMEOUT = 180000;

class ImageError extends Error {}

function explain(body) {
  const raw = String(body.error || body.message || "").trim();
  const low = raw.toLowerCase();
  if (low.includes("turnstile") || low.includes("522")) {
    return "that provider is down right now (it could not clear its own bot check). try another model or again later.";
  }
  if (low.includes("401") || low.includes("unauthor")) {
    return "that provider rejected the request. try a different model.";
  }
  if (low.includes("429") || low.includes("rate")) {
    return "that provider is rate limiting right now. wait a minute and try again.";
  }
  return raw || "the image service refused the request";
}

function clamp(value, fallback) {
  const number = parseInt(value, 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(256, Math.min(MAX_SIDE, number));
}

function decodeDataUrl(dataUrl) {
  if (!dataUrl || !String(dataUrl).includes(",")) return null;
  const [header, blob] = String(dataUrl).split(",");
  let mime = "image/png";
  const match = header.match(/data:([^;]+)/);
  if (match) mime = match[1];
  try {
    return { buffer: Buffer.from(blob, "base64"), mime };
  } catch {
    return null;
  }
}

function extFor(mime) {
  const map = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
  };
  return map[String(mime || "").toLowerCase()] || ".png";
}

function stamp() {
  return new Date().toISOString().replace(/[-:T]/g, "").slice(8, 14);
}

function save(folder, buffer, mime, stem) {
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${stem}-${stamp()}${extFor(mime)}`);
  fs.writeFileSync(file, buffer);
  return file;
}

async function call(url, payload) {
  const response = await request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    timeout: TIMEOUT,
  });

  let body;
  try {
    body = response.json();
  } catch {
    throw new ImageError(`the image service returned ${response.status} and not json`);
  }
  if (!body.success) throw new ImageError(explain(body));
  return body.data || {};
}

async function download(url) {
  const response = await request(url, { timeout: TIMEOUT });
  if (response.status >= 400) {
    throw new ImageError("could not download the finished image");
  }
  const buffer = response.buffer || Buffer.from(response.text, "binary");
  return { buffer, mime: response.headers["content-type"] || "image/png" };
}

// ---------------------------------------------------------------- generate

async function generate(folder, prompt, opts = {}) {
  const text = String(prompt || "").trim();
  if (!text) throw new ImageError("a prompt is needed to generate an image");

  let model = String(opts.model || DEFAULT_MODEL).toLowerCase();
  if (!MODELS.includes(model)) model = DEFAULT_MODEL;

  const payload = {
    action: "generate",
    prompt: text,
    model,
    width: clamp(opts.width, 1024),
    height: clamp(opts.height, 1024),
    format: "png",
    nologo: "true",
  };
  if (opts.seed !== undefined && opts.seed !== null && opts.seed !== "") {
    payload.seed = String(opts.seed);
  }
  if (opts.negative) payload.negative_prompt = String(opts.negative);
  if (opts.enhance) payload.enhance = "true";

  // these endpoints have no SLA and fall over independently, so try each

  const failures = [];
  for (const [name, attempt] of [
    ["pollinations", async () => {
      const data = await call(GENERATE_URL, payload);
      let decoded = decodeDataUrl(data.dataUrl);
      if (!decoded && data.imageUrl) decoded = await download(data.imageUrl);
      return decoded;
    }],
    ["freeimage", async () => {
      const data = await call(FREEIMAGE_URL, {
        action: "generate",
        prompt: payload.prompt,
        width: String(payload.width),
        height: String(payload.height),
        nologo: "true",
      });
      let decoded = decodeDataUrl(data.dataUrl || data.base64);
      if (!decoded && data.url) decoded = await download(data.url);
      return decoded;
    }],
  ]) {
    try {
      const got = await attempt();
      if (got && got.buffer) return save(folder, got.buffer, got.mime, "generated");
      failures.push(`${name}: no image`);
    } catch (err) {
      failures.push(`${name}: ${err.message}`);
    }
  }

  throw new ImageError(
    "every image provider refused this one.\n  " + failures.slice(-2).join("\n  ")
  );
}

// -------------------------------------------------------------------- edit

async function publish(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new ImageError(`no such image: ${path.basename(String(filePath))}`);
  }
  const name = path.basename(filePath);
  const boundary = "----vex" + Date.now();
  const head =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="${name}"\r\n` +
    `Content-Type: application/octet-stream\r\n\r\n`;
  const mid = `\r\n--${boundary}\r\nContent-Disposition: form-data; name="action"\r\n\r\nupload\r\n--${boundary}--\r\n`;
  const body = Buffer.concat([
    Buffer.from(head, "utf8"),
    fs.readFileSync(filePath),
    Buffer.from(mid, "utf8"),
  ]);

  const response = await request(UPLOAD_URL, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body,
    timeout: TIMEOUT,
  });

  let parsed;
  try {
    parsed = response.json();
  } catch {
    throw new ImageError("the upload service returned something unreadable");
  }

  const files = (parsed.data && parsed.data.files) || [];
  const url = (files.find((row) => row && row.url) || {}).url;
  if (!url) throw new ImageError(explain(parsed));
  return url;
}

async function edit(folder, source, prompt) {
  const text = String(prompt || "").trim();
  if (!text) throw new ImageError("say what to change about the image");

  const src = String(source || "");
  const publicUrl = src.startsWith("http://") || src.startsWith("https://")
    ? src
    : await publish(src);

  const data = await call(EDIT_URL, { action: "edit", image: publicUrl, prompt: text });
  const url = data.image;
  if (!url) throw new ImageError("the editor said it worked but sent no image");

  const got = await download(url);
  return save(folder, got.buffer, got.mime, "edited");
}

// ------------------------------------------------------------------- blend

async function blend(folder, images, prompt) {
  const list = (images || []).filter(Boolean);
  if (!list.length) throw new ImageError("give me at least one image to blend");
  if (list.length > 4) {
    throw new ImageError("that is more than four images. pick the four that matter.");
  }

  const payload = { prompt: String(prompt || "blend these images together") };
  for (let i = 0; i < list.length; i += 1) {
    const src = String(list[i]);
    payload[`image${i + 1}`] = src.startsWith("http")
      ? src
      : await publish(src);
  }

  const data = await call(BLEND_URL, payload);
  const url = data.image || data.url || data.result;
  if (!url) throw new ImageError("the blend said it worked but sent no image");

  const got = await download(url);
  return save(folder, got.buffer, got.mime, "blended");
}

module.exports = {
  generate,
  edit,
  blend,
  ImageError,
  MODELS,
  DEFAULT_MODEL,
  decodeDataUrl,
  extFor,
  clamp,
  explain,
};
