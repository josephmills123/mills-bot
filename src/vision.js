"use strict";

// Uploading an image so the model can actually look at it. The web endpoint accepts an upload, holds it, then lets a completion reference it by id. The file is not usable until its status flips from PENDING to SUCCESS, so the upload is followed by a short poll.


const fs = require("fs");
const path = require("path");

const { request, multipart } = require("./http");

const IMAGE_EXT = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"];
const TEXT_EXT = [".txt", ".md", ".csv", ".json", ".py", ".js", ".html", ".log", ".yml", ".yaml"];
const DOC_EXT = [".pdf", ".docx", ".xlsx", ".pptx"];

const POLL_TRIES = 20;
const POLL_WAIT = 600;

const MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".pdf": "application/pdf",
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function kindFor(name) {
  const lower = String(name || "").toLowerCase();
  if (IMAGE_EXT.some((ext) => lower.endsWith(ext))) return "image";
  if (TEXT_EXT.some((ext) => lower.endsWith(ext))) return "text";
  if (DOC_EXT.some((ext) => lower.endsWith(ext))) return "doc";
  return null;
}

function mimeFor(name) {
  const ext = path.extname(String(name || "")).toLowerCase();
  return MIME[ext] || "application/octet-stream";
}

// Only images go up: the upload endpoint rejects most other types anyway.

async function uploadForClient(client, filePath) {
  const kind = kindFor(filePath);
  if (kind !== "image") return [];

  const buffer = fs.readFileSync(filePath);
  const name = path.basename(filePath);
  const header = await client.powHeader("/api/v0/file/upload_file");

  const form = multipart("file", name, buffer, mimeFor(name));

  const response = await request("https://chat.deepseek.com/api/v0/file/upload_file", {
    method: "POST",
    headers: {
      ...client.headers,
      "x-ds-pow-response": header,
      "content-type": form.contentType,
    },
    body: form.body,
    timeout: 180000,
  });

  let body;
  try {
    body = response.json();
  } catch {
    throw new Error(`upload returned ${response.status} and not json`);
  }

  const biz = body && body.data && body.data.biz_data;
  if (!biz) throw new Error((body && body.msg) || "upload rejected");

  const fileId = biz.id || biz.file_id;
  if (!fileId) throw new Error("upload gave no file id");

  // wait for it to be readable

  for (let attempt = 0; attempt < POLL_TRIES; attempt += 1) {
    try {
      const check = await request(
        `https://chat.deepseek.com/api/v0/file/fetch_files?file_ids=${encodeURIComponent(fileId)}`,
        { headers: client.headers, timeout: 30000 }
      );
      const info = check.json();
      const files = (info && info.data && info.data.biz_data && info.data.biz_data.files) || [];
      const status = files[0] && files[0].status;
      if (status === "SUCCESS") return [fileId];
      if (status === "FAILED" || status === "ERROR") {
        const reason = files[0].error_code || "rejected";
        throw new Error("server rejected the file (" + reason + ")");
      }
    } catch (err) {
      if (/status/.test(String(err.message))) throw err;
    }
    await sleep(POLL_WAIT);
  }

  throw new Error("upload never became ready");
}

// The fallback: have a fresh session look at the image and report back in words. This is NOT how it should normally work. The native path — attach the file id to the model's own next round — is what it feels like to drop a photo into the chat yourself, and it is the one to use. But when that fails, the alternative is a model describing a page it cannot see, which is worse than any amount of indirection. So this exists as a second attempt: one throwaway session, the image attached there, and a description returned as text. Clearly labelled as second-hand when it is used.

async function describeViaSession(client, filePath, question) {
  const ids = await uploadForClient(client, filePath);
  if (!ids.length) throw new Error("the image could not be uploaded");

  const sessionId = await client.newSession();
  const ask =
    (question || "Describe this image in detail.") +
    " Say what is on screen: layout, any text, buttons and their approximate " +
    "positions in pixels, and anything that looks interactive. Be concrete.";

  const { text } = await client.complete(ask, sessionId, null, ids);
  return String(text || "").trim();
}

module.exports = {
  uploadForClient,
  describeViaSession,
  kindFor,
  mimeFor,
  IMAGE_EXT,
  TEXT_EXT,
  DOC_EXT,
};
