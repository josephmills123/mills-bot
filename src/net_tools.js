"use strict";

// Extended toolset: http (curl/wget-style), scrape, browser-render fallback, video (ffmpeg/ffprobe), image processing (ffmpeg), and archive packing. Dependency policy: curl, python3 stdlib, ffmpeg/ffprobe, node, unzip/tar only.


const fs = require("fs");
const path = require("path");
const { execFile, execFileSync } = require("child_process");
const config = require("./config");

const SHELL_TIMEOUT = 120000;
const HTTP_TIMEOUT = 60000;
const OUT_LIMIT = 20000;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0 Safari/537.36";

function have(bin) {
  try {
    execFileSync("sh", ["-c", `command -v ${bin}`], { stdio: "ignore", timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

function clip(text) {
  const s = String(text ?? "");
  if (s.length > OUT_LIMIT) {
    return s.slice(0, OUT_LIMIT) + `\n\n[cut at ${OUT_LIMIT} chars, full is ${s.length}]`;
  }
  return s;
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, {
      cwd: opts.cwd,
      timeout: opts.timeout || SHELL_TIMEOUT,
      maxBuffer: opts.maxBuffer || 64 * 1024 * 1024,
      encoding: "utf8",
    }, (error, stdout, stderr) => {
      const body = [stdout, stderr].filter(Boolean).join("\n").trim();
      if (error && !body) return resolve(`error: ${error.message}`);
      resolve(body || "(no output)");
    });
  });
}

function root(userId) { return config.userWorkspace(userId); }

function resolveIn(userId, target) {
  const base = root(userId);
  const full = path.resolve(base, String(target || "."));
  const rel = path.relative(base, full);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("path escapes your workspace");
  return full;
}

function curlArgs(o) {
  const a = ["-sS", "-L", "--max-time", String(Math.ceil((o.timeout || HTTP_TIMEOUT) / 1000))];
  if (o.method) a.push("-X", String(o.method).toUpperCase());
  if (o.headers && typeof o.headers === "object") {
    for (const [k, v] of Object.entries(o.headers)) a.push("-H", `${k}: ${v}`);
  } else if (typeof o.headers === "string" && o.headers.trim()) {
    a.push("-H", o.headers.trim());
  }
  if (!o.headers || !/user-agent/i.test(String(o.headers))) a.push("-A", o.ua || UA);
  if (o.data !== undefined && o.data !== null) a.push("--data-binary", typeof o.data === "string" ? o.data : JSON.stringify(o.data));
  if (o.json) {
    a.push("-H", "Content-Type: application/json");
    a.push("--data-binary", typeof o.json === "string" ? o.json : JSON.stringify(o.json));
  }
  if (o.showHeaders) a.push("-D", "-");
  if (o.insecure) a.push("-k");
  return a;
}

async function http(userId, args) {
  const url = String(args.url || "").trim();
  if (!url) return "error: url required";
  if (!/^https?:\/\//i.test(url)) return "error: url must start with http(s)://";
  const base = root(userId);
  const save = args.save ? resolveIn(userId, args.save) : null;
  const a = curlArgs(args);
  a.push("-w", "\n[status %{http_code}] [bytes %{size_download}] [type %{content_type}]");
  if (save) {
    fs.mkdirSync(path.dirname(save), { recursive: true });
    a.push("-o", save);
    a.push(url);
    const out = await run("curl", a, { cwd: base, timeout: (args.timeout || HTTP_TIMEOUT) });
    const size = fs.existsSync(save) ? fs.statSync(save).size : 0;
    return `saved ${path.relative(base, save)} (${size} bytes)\n${clip(out)}`;
  }
  a.push(url);
  const out = await run("curl", a, { cwd: base, timeout: (args.timeout || HTTP_TIMEOUT) });
  return clip(out);
}

async function wget(userId, args) {
  let save = args.save || args.output;
  if (!save) {
    try { const u = new URL(String(args.url)); save = path.basename(u.pathname) || "download.bin"; }
    catch { save = "download.bin"; }
  }
  return http(userId, { ...args, save });
}

const SCRAPE_PY = String.raw`
import sys, json, re, html
from html.parser import HTMLParser
mode = sys.argv[1]
sel = sys.argv[2] if len(sys.argv) > 2 else ""
data = sys.stdin.read()
class P(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.title=""; self._intitle=False
        self.metas=[]; self.links=[]; self.imgs=[]; self.text=[]; self.scripts=[]
        self._skip=0; self._inscript=False
    def handle_starttag(self, tag, attrs):
        a=dict(attrs)
        if tag=="title": self._intitle=True
        elif tag=="meta": self.metas.append(a)
        elif tag=="a" and a.get("href"): self.links.append(a["href"])
        elif tag=="img" and a.get("src"): self.imgs.append(a["src"])
        elif tag in ("script","style"): self._skip+=1; self._inscript=(tag=="script")
    def handle_endtag(self, tag):
        if tag=="title": self._intitle=False
        if tag in ("script","style") and self._skip>0: self._skip-=1; self._inscript=False
    def handle_data(self, d):
        if self._inscript: self.scripts.append(d)
        if self._intitle: self.title+=d
        if self._skip==0:
            t=d.strip()
            if t: self.text.append(t)
p=P(); p.feed(data)
if mode=="json":
    print(json.dumps({"title":html.unescape(p.title.strip()),"metas":p.metas,"links":p.links,"images":p.imgs,"text":"\n".join(p.text),"scripts":"\n".join(p.scripts)}, ensure_ascii=False))
elif mode=="links":
    [print(l) for l in p.links]
elif mode=="images":
    [print(i) for i in p.imgs]
elif mode=="title":
    print(html.unescape(p.title.strip()))
elif mode=="regex":
    pat=re.compile(sel)
    [print(line) for line in p.text if pat.search(line)]
else:
    print("\n".join(p.text))
`;

async function scrape(userId, args) {
  const url = String(args.url || "").trim();
  if (!url) return "error: url required";
  if (!/^https?:\/\//i.test(url)) return "error: url must start with http(s)://";
  const base = root(userId);
  const raw = await run("curl", [...curlArgs({ headers: args.headers, ua: args.ua }), url], { cwd: base, timeout: args.timeout || HTTP_TIMEOUT });
  if (/^error:/.test(raw)) return raw;
  const mode = String(args.mode || "text").toLowerCase();
  const allowed = ["json", "links", "images", "text", "title", "regex"];
  const m = allowed.includes(mode) ? mode : "text";
  const sel = String(args.selector || args.regex || "");
  return new Promise((resolve) => {
    const child = execFile("python3", ["-c", SCRAPE_PY, m, sel], { cwd: base, timeout: 60000, maxBuffer: 64 * 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error && !stdout) return resolve(`scrape error: ${error.message}\n${stderr || ""}`);
      resolve(clip(stdout || "(empty)"));
    });
    child.stdin.write(raw);
    child.stdin.end();
  });
}

async function browser(userId, args) {
  const url = String(args.url || "").trim();
  if (!url) return "error: url required";
  const base = root(userId);
  const hasPlaywright = fs.existsSync(path.join(config.ROOT, "node_modules", "playwright")) || fs.existsSync(path.join(config.ROOT, "node_modules", "playwright-core"));
  if (hasPlaywright) {
    const script = String.raw`
const { chromium } = require("playwright");
(async () => {
  const b = await chromium.launch({ args: ["--no-sandbox"] });
  const p = await b.newPage({ userAgent: process.env.VEX_UA });
  await p.goto(process.argv[2], { waitUntil: "networkidle", timeout: 45000 }).catch(()=>{});
  const html = await p.content();
  const title = await p.title();
  if (process.argv[3]) await p.screenshot({ path: process.argv[3], fullPage: true });
  console.log(JSON.stringify({ title, html }));
  await b.close();
})();
`;
    const shot = args.screenshot ? resolveIn(userId, args.screenshot) : "";
    const out = await run("node", ["-e", script, url, shot], { cwd: base, timeout: 90000, maxBuffer: 64 * 1024 * 1024 });
    try {
      const j = JSON.parse(out.trim().split("\n").pop());
      return clip(`title: ${j.title}\n\n${j.html.slice(0, 8000)}`);
    } catch { return clip(`browser raw:\n${out}`); }
  }
  const fetched = await http(userId, { url, headers: args.headers });
  return "[no headless browser installed — JS not executed; static fetch below]\ninstall: cd " + config.ROOT + " && npm i playwright && npx playwright install chromium\n\n" + clip(fetched);
}

async function video(userId, args) {
  const action = String(args.action || "probe").toLowerCase();
  const base = root(userId);
  if (action === "watch") {
    const input = String(args.url || args.input || args.file || "").trim();
    if (!input) return "error: give a public video URL or a workspace file path";
    let src;
    if (/^https?:\/\//i.test(input)) {
      if (!have("yt-dlp")) return "yt-dlp is not installed on this runner";
      const downloaded = `watch_${Date.now()}.%(ext)s`;
      const target = path.join(base, downloaded);
      const fetched = await run("yt-dlp", ["--no-playlist", "-f", "bv*[height<=720]+ba/b[height<=720]/best", "--merge-output-format", "mp4", "-o", target, input], { cwd: base, timeout: 600000, maxBuffer: 8 * 1024 * 1024 });
      const match = fs.readdirSync(base).filter((n) => n.startsWith(path.basename(downloaded).split("%")[0].replace("%(ext)s", "")) && /\.(mp4|mkv|webm|mov)$/i.test(n)).sort().pop();
      if (!match) return `video download failed:\n${clip(fetched)}`;
      src = path.join(base, match);
    } else {
      src = resolveIn(userId, input);
      if (!fs.existsSync(src)) return "no such input file";
    }
    if (!have("ffmpeg")) return "ffmpeg is not installed";
    const stem = `watch_${Date.now()}`;
    const frameDir = path.join(base, stem + "_frames");
    fs.mkdirSync(frameDir, { recursive: true });
    const framePattern = path.join(frameDir, "frame_%02d.jpg");
    const frameResult = await run("ffmpeg", ["-y", "-i", src, "-vf", "fps=1/8,scale=768:-1", "-frames:v", String(Math.max(1, Math.min(24, Number(args.max_frames) || 16))), framePattern], { cwd: base, timeout: 300000, maxBuffer: 4 * 1024 * 1024 });
    const frames = fs.readdirSync(frameDir).filter((n) => /\.jpg$/i.test(n)).sort().map((n) => path.relative(base, path.join(frameDir, n)));
    const transcriptPath = path.join(base, stem + ".transcript.txt");
    let transcript = "No caption transcript was available.";
    if (have("yt-dlp") && /^https?:\/\//i.test(input)) {
      const subBase = path.join(base, stem);
      await run("yt-dlp", ["--skip-download", "--write-subs", "--write-auto-subs", "--sub-langs", "en.*,en", "--sub-format", "vtt", "-o", subBase, input], { cwd: base, timeout: 180000, maxBuffer: 2 * 1024 * 1024 });
      const sub = fs.readdirSync(base).find((n) => n.startsWith(stem) && /\.vtt$/i.test(n));
      if (sub) {
        const raw = fs.readFileSync(path.join(base, sub), "utf8");
        transcript = raw.split(/\r?\n/).filter((line) => line.trim() && !/^WEBVTT|^NOTE|^Kind:|^Language:|^\d+$|^\d{2}:\d{2}/.test(line.trim())).map((line) => line.replace(/<[^>]+>/g, "").trim()).filter(Boolean).join(" ").slice(0, 24000) || transcript;
      }
    }
    if (transcript === "No caption transcript was available.") {
      const audioPath = path.join(base, stem + ".audio.wav");
      await run("ffmpeg", ["-y", "-i", src, "-vn", "-ac", "1", "-ar", "16000", "-t", "240", audioPath], { cwd: base, timeout: 180000, maxBuffer: 1024 * 1024 });
      if (fs.existsSync(audioPath) && fs.statSync(audioPath).size > 1000) {
        try {
          const speech = await require("./voice").transcribe(audioPath);
          if (speech.ok) transcript = speech.text;
          else transcript = `No captions; speech fallback unavailable: ${speech.reason}`;
        } catch (err) { transcript = `No captions; speech fallback failed: ${err.message}`; }
      }
      try { fs.unlinkSync(audioPath); } catch {}
    }
    fs.writeFileSync(transcriptPath, transcript + "\n", "utf8");
    const probe = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", src], { cwd: base, timeout: 30000 });
    return `Video watched: ${path.relative(base, src)}\nDuration seconds: ${probe.trim() || "unknown"}\nFrames extracted (inspect all): ${frames.join(", ") || "none"}\nTranscript: ${path.relative(base, transcriptPath)}\nTranscript text: ${transcript.slice(0, 12000)}\nFrame extraction: ${clip(frameResult).slice(0, 500)}`;
  }
  const src = resolveIn(userId, args.input || args.file || "");
  if (!fs.existsSync(src)) return "no such input file";
  const ext = action === "gif" ? ".gif" : action === "audio" ? ".mp3" : path.extname(src) || ".mp4";
  const outName = args.output || `vid_${action}_${Date.now()}${ext}`;
  const out = resolveIn(userId, outName);
  const A = String(args.args || "").split(/\s+/).filter(Boolean);
  let argv;
  if (action === "probe") { if (!have("ffprobe")) return "ffprobe not installed"; return clip(await run("ffprobe", ["-v","error","-show_format","-show_streams","-print_format","json",src], { cwd: base, timeout: 60000 })); }
  if (action === "convert") argv = ["-y","-i",src,...A,out];
  else if (action === "trim") argv = ["-y","-ss",String(args.start||0),"-to",String(args.end||""),"-i",src,"-c","copy",out];
  else if (action === "frame") argv = ["-y","-ss",String(args.time||0),"-i",src,"-frames:v","1",out];
  else if (action === "gif") argv = ["-y","-ss",String(args.start||0),"-t",String(args.duration||5),"-i",src,"-vf","fps=12,scale=480:-1:flags=lanczos",out];
  else if (action === "audio") argv = ["-y","-i",src,"-vn",out];
  else if (action === "mute") argv = ["-y","-i",src,"-an","-c:v","copy",out];
  else if (action === "scale") argv = ["-y","-i",src,"-vf",`scale=${args.width||-2}:${args.height||-2}`,out];
  else if (action === "thumb") argv = ["-y","-ss",String(args.time||1),"-i",src,"-frames:v","1","-vf","scale=640:-1",out];
  else return "unknown action: probe, convert, trim, frame, gif, audio, mute, scale, thumb";
  if (!have("ffmpeg")) return "ffmpeg not installed";
  const r = await run("ffmpeg", argv, { cwd: base, timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
  const size = fs.existsSync(out) ? fs.statSync(out).size : 0;
  return `${action} done -> ${path.relative(base, out)} (${size} bytes)\n${clip(r).slice(0, 800)}`;
}

async function imgproc(userId, args) {
  const action = String(args.action || "convert").toLowerCase();
  const base = root(userId);
  const src = resolveIn(userId, args.input || args.image || "");
  if (!fs.existsSync(src)) return "no such input image";
  const out = resolveIn(userId, args.output || `img_${action}_${Date.now()}${args.format ? "." + args.format : path.extname(src)}`);
  let argv;
  if (action === "resize" || action === "scale") argv = ["-y","-i",src,"-vf",`scale=${args.width||-2}:${args.height||-2}`,out];
  else if (action === "crop") argv = ["-y","-i",src,"-vf",`crop=${args.width}:${args.height}:${args.x||0}:${args.y||0}`,out];
  else if (action === "thumb") argv = ["-y","-i",src,"-vf","scale=320:-1",out];
  else if (action === "rotate") argv = ["-y","-i",src,"-vf",`rotate=${(Number(args.degrees||90)*Math.PI)/180}`,out];
  else if (action === "convert") argv = ["-y","-i",src,out];
  else return "unknown action: resize, crop, thumb, rotate, convert";
  if (!have("ffmpeg")) return "ffmpeg not installed";
  const r = await run("ffmpeg", argv, { cwd: base, timeout: 120000 });
  const size = fs.existsSync(out) ? fs.statSync(out).size : 0;
  return `${action} -> ${path.relative(base, out)} (${size} bytes)\n${clip(r).slice(0, 500)}`;
}

async function pack(userId, args) {
  const action = String(args.action || "create").toLowerCase();
  const base = root(userId);
  if (action === "create") {
    const items = Array.isArray(args.items) ? args.items : String(args.items || args.path || "").split(/[,\s]+/).filter(Boolean);
    if (!items.length) return "error: items required";
    for (const it of items) resolveIn(userId, it);
    const out = resolveIn(userId, args.output || `archive_${Date.now()}.zip`);
    if (out.endsWith(".zip")) {
      const r = await run("python3", ["-c","import zipfile,sys; z=zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED); [z.write(p) for p in sys.argv[2:]]; z.close()", out, ...items.map((i)=>resolveIn(userId,i))], { cwd: base, timeout: 120000 });
      return `created ${path.relative(base, out)}\n${clip(r)}`;
    }
    const r = await run("tar", ["cf", out, ...items], { cwd: base, timeout: 120000 });
    return `created ${path.relative(base, out)}\n${clip(r)}`;
  }
  if (action === "extract" || action === "unpack") {
    const src = resolveIn(userId, args.input || args.path || "");
    if (!fs.existsSync(src)) return "no such archive";
    const folder = path.join(path.dirname(src), `${path.basename(src, path.extname(src))}-unpacked`);
    fs.mkdirSync(folder, { recursive: true });
    const r = src.endsWith(".zip") ? await run("unzip", ["-o","-q",src,"-d",folder], { cwd: base, timeout: 120000 }) : await run("tar", ["xf",src,"-C",folder], { cwd: base, timeout: 120000 });
    return `extracted into ${path.basename(folder)}\n${clip(r)}`;
  }
  return "unknown action: use create or extract";
}

module.exports = { http, wget, scrape, browser, video, imgproc, pack };
