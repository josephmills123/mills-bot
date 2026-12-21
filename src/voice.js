"use strict";

// Voice notes, turned into words. A person sends a voice message and the agent should answer it. The web UI has no audio input of its own, so something has to turn the audio into text before the model ever sees it. Why not upload the audio to the model's own file endpoint --------------------------------------------------------- That endpoint takes images and documents. Audio is not a shape it is known to accept, and a rejected upload is silent — the model gets nothing and answers from a filename, which is the same blindness that made screenshots useless. So the transcript is what goes up, with the fact that it was spoken said plainly. That is honest about the medium, needs no API nobody has confirmed, and works today. The transcript carries a tag, so the model knows it came in as speech and can answer the way it would to a voice note — shorter, more conversational, and without asking someone to re-type what they already said out loud.


const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

// The public chromium client key for Google's legacy web-speech endpoint. It is

// the same key any Chrome build ships with, not a personal credential.

const SPEECH_KEY = "AIzaSyBOti4mM-6x9WDnZIjIeyEU21OpBXqWBgw";
const SPEECH_URL = "https://www.google.com/speech-api/v2/recognize";

const AUDIO_EXT = [".ogg", ".oga", ".opus", ".mp3", ".m4a", ".wav", ".aac", ".flac", ".webm", ".amr"];

const MAX_SECONDS = 240;

function isAudio(name) {
  const lower = String(name || "").toLowerCase();
  return AUDIO_EXT.some((ext) => lower.endsWith(ext));
}

function run(cmd, args, timeout = 60000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).split("\n")[0]));
      else resolve(stdout);
    });
  });
}

// How long it is, in seconds. Null when ffprobe cannot say.

async function duration(filePath) {
  try {
    const out = await run("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath,
    ]);
    const value = parseFloat(String(out).trim());
    return Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
  } catch {
    return null;
  }
}

// Loudest sample in the file, so silence can be reported as silence. ffmpeg writes volumedetect's numbers to stderr, not stdout, so this captures both streams. Reading only stdout returns an empty string, the peak comes back unknown, and a muted microphone gets reported as "no speech recognised" — which sends someone hunting for a transcription bug that does not exist.

function loudness(filePath) {
  return new Promise((resolve) => {
    execFile(
      "ffmpeg",
      ["-v", "info", "-i", filePath, "-af", "volumedetect", "-f", "null", "-"],
      { timeout: 60000, maxBuffer: 8 * 1024 * 1024 },
      (_err, stdout, stderr) => resolve(`${stdout || ""}\n${stderr || ""}`)
    );
  });
}

// Transcribe an audio file. Returns `{ ok, text, seconds, silent, reason }`. Never throws: a voice note that cannot be read has to produce a sentence the model can act on, not an exception that takes the turn down.

async function transcribe(filePath, options = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, text: "", reason: "the audio file is not there" };
  }

  const seconds = await duration(filePath);
  if (seconds !== null && seconds > MAX_SECONDS) {
    return {
      ok: false,
      text: "",
      seconds,
      reason: `that is ${Math.round(seconds)}s of audio, longer than the ${MAX_SECONDS}s this can read`,
    };
  }

  // A silent recording is the most common failure and the most confusing one:

  // the endpoint says "no speech", which reads like a bug rather than a muted

  // microphone. Measuring first lets the answer say which it was.

  const levels = await loudness(filePath);
  const peak = /max_volume:\s*(-?[\d.]+) dB/.exec(levels);
  const peakDb = peak ? parseFloat(peak[1]) : null;
  if (peakDb !== null && peakDb < -45) {
    return {
      ok: false,
      text: "",
      seconds,
      silent: true,
      reason: "the recording is silent — the microphone did not pick anything up",
    };
  }

  const temp = path.join(os.tmpdir(), `vex-voice-${process.pid}-${Date.now()}.raw`);
  try {
    await run("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-i",
      filePath,
      "-ar",
      "16000",
      "-ac",
      "1",
      "-f",
      "s16le",
      temp,
    ]);

    const pcm = fs.readFileSync(temp);
    if (!pcm.length) {
      return { ok: false, text: "", seconds, reason: "the audio came out empty" };
    }

    const lang = options.lang || "en-US";
    const url = `${SPEECH_URL}?client=chromium&lang=${encodeURIComponent(lang)}&key=${SPEECH_KEY}&pFilter=0`;

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "audio/L16; rate=16000" },
      body: pcm,
    });

    if (!response.ok) {
      return {
        ok: false,
        text: "",
        seconds,
        reason: `the speech service answered ${response.status}`,
      };
    }

    // the response is one JSON object per line, one per chunk of audio

    const body = await response.text();
    const pieces = [];
    for (const line of body.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        for (const result of parsed.result || []) {
          const best = (result.alternative || [])[0];
          if (best && best.transcript) pieces.push(best.transcript);
        }
      } catch {
        // a chunk that will not parse is skipped, not fatal

      }
    }

    const text = pieces.join(" ").replace(/\s+/g, " ").trim();
    if (!text) {
      return {
        ok: false,
        text: "",
        seconds,
        silent: true,
        reason: "no speech was recognised in that recording",
      };
    }

    return { ok: true, text, seconds };
  } catch (err) {
    return {
      ok: false,
      text: "",
      seconds,
      reason: `could not read the audio: ${String(err.message || err).split("\n")[0]}`,
    };
  } finally {
    try {
      fs.unlinkSync(temp);
    } catch {
      // the temp file may never have been made

    }
  }
}

// What the model sees in place of the audio. The tag matters. Without it the model reads a bare sentence and has no idea it was spoken, so it replies in a wall of text to someone who just talked into their phone.

function asPrompt(result) {
  if (!result.ok) {
    return `[voice message${result.seconds ? `, ${result.seconds}s` : ""} — could not be transcribed: ${result.reason}]`;
  }
  const length = result.seconds ? `${result.seconds}s` : "a voice note";
  return `[voice message, ${length} — transcribed]\n"${result.text}"`;
}

module.exports = { transcribe, asPrompt, isAudio, duration, AUDIO_EXT, MAX_SECONDS };
