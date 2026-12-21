"use strict";

// HTTP through node's own https module. fetch (undici) times out on some hosts — an IPv6 route that blackholes is the usual cause — while the plain https module works fine when pinned to IPv4. Everything that talks to the network goes through here so there is one place to fix it.


const https = require("https");
const http = require("http");
const { URL } = require("url");

const DEFAULT_TIMEOUT = 60000;

// @param {string} url @param {object} opts { method, headers, body, timeout, family } @returns {Promise<{status:number, headers:object, text:string, json:()=>any}>}

function request(url, opts = {}) {
  const {
    method = "GET",
    headers = {},
    body = null,
    timeout = DEFAULT_TIMEOUT,
    family = 4,
  } = opts;

  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (err) {
      reject(new Error(`bad url: ${url}`));
      return;
    }

    const lib = parsed.protocol === "http:" ? http : https;
    const payload = body === null || body === undefined ? null : body;

    const req = lib.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === "http:" ? 80 : 443),
        path: parsed.pathname + parsed.search,
        method,
        headers: {
          ...(payload ? { "content-length": Buffer.byteLength(payload) } : {}),
          ...headers,
        },
        timeout,
        family,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks);
          const text = raw.toString("utf8");
          resolve({
            status: res.statusCode || 0,
            headers: res.headers || {},
            text,
            buffer: raw,
            json: () => JSON.parse(text),
          });
        });
        res.on("error", reject);
      }
    );

    req.on("error", (err) => reject(err));
    req.on("timeout", () => {
      req.destroy(new Error(`request timed out after ${timeout}ms`));
    });

    if (payload) req.write(payload);
    req.end();
  });
}

function postJson(url, payload, opts = {}) {
  return request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...(opts.headers || {}) },
    body: JSON.stringify(payload),
    ...opts,
  });
}

// A streaming POST: hands back the response object for SSE reading.

function stream(url, opts = {}) {
  const {
    method = "POST",
    headers = {},
    body = null,
    timeout = 300000,
    family = 4,
  } = opts;

  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const payload = body === null || body === undefined ? null : body;

    const req = https.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: parsed.pathname + parsed.search,
        method,
        headers: {
          ...(payload ? { "content-length": Buffer.byteLength(payload) } : {}),
          ...headers,
        },
        timeout,
        family,
      },
      resolve
    );

    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("stream timed out")));
    if (payload) req.write(payload);
    req.end();
  });
}

// Build a multipart/form-data body. Returns { body, contentType }.

function multipart(fieldName, filename, buffer, mime) {
  const boundary = `----vex${Math.random().toString(16).slice(2)}${Date.now()}`;
  const head =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
    `Content-Type: ${mime}\r\n\r\n`;
  const tail = `\r\n--${boundary}--\r\n`;
  return {
    body: Buffer.concat([Buffer.from(head, "utf8"), buffer, Buffer.from(tail, "utf8")]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

module.exports = { request, postJson, stream, multipart };
