"use strict";

// The turn loop, one conversation at a time per user. Same shape as the Python agent: append the message, send it into the live session, run whatever tools the model asked for, feed the results back, and repeat until it answers in prose or hits the ceiling.


const fs = require("fs");
const path = require("path");

const config = require("./config");
const prompt = require("./prompt");
const quota = require("./quota");
const stateStore = require("./state");
const toolcalls = require("./toolcalls");
const tools = require("./tools");
const vision = require("./vision");

// One retry, not two: on a slow backend each extra round trip costs real
// wait time, and a model that can't format a tool call once rarely fixes
// itself on a second try. This only shortens a doomed reply, not a working one.
const MAX_REPAIRS = 1;

// Long turns used to be capped at 30 rounds because every round re-sends the
// whole transcript. Pruning is the better lever: the last few tool results stay
// intact (they are what the model is reasoning over right now), and everything
// older is shortened to its beginning. The task keeps its context, the request
// stays small, and nobody has to be told "say continue".
const RECENT_TOOL_RESULTS = 8;
const OLD_TOOL_RESULT_CAP = 1200;

function pruneOldToolResults(history) {
  let seen = 0;
  for (let i = (history || []).length - 1; i >= 0; i -= 1) {
    const entry = history[i];
    if (!entry || entry.role !== "tool") continue;
    seen += 1;
    if (seen <= RECENT_TOOL_RESULTS) continue;
    const text = String(entry.content || "");
    if (text.length <= OLD_TOOL_RESULT_CAP) continue;
    entry.content =
      text.slice(0, OLD_TOOL_RESULT_CAP) +
      `\n[... ${text.length - OLD_TOOL_RESULT_CAP} more characters of this older tool output were trimmed to save context ...]`;
  }
}

// A tool that produces a picture names it in its output. These are the forms

// that name takes across the image, browser, video and imgproc tools.

const IMAGE_IN_OUTPUT = /([\w./-]+\.(?:png|jpe?g|webp|gif|bmp))\b/gi;

// Find the images a tool just produced, so the model can look at them. This is the fix for a blind spot that took a while to see: `browser screenshot` took the picture and sent it to the person, and the model got back only the words "saved shot.png". So it described a screenshot it had never seen, and every visual judgement it made about a page was a guess. The image is uploaded through the same path an incoming photo uses, and the returned file id is attached to the model's next request. From then on it is looking at the picture, not at its filename.

async function imageRefsFrom(userId, output, client, since = 0, uploader = null) {
  const refs = [];
  const blind = [];
  if (!client || !output) return { refs, blind };

  const workspace = config.userWorkspace(userId);
  const seen = new Set();

  for (const match of String(output).matchAll(IMAGE_IN_OUTPUT)) {
    const named = match[1];
    if (seen.has(named)) continue;
    seen.add(named);

    // the output may name it relative to the workspace or with a full path

    const candidates = [path.resolve(workspace, named), path.resolve(named)].filter(
      (candidate) => {
        const relative = path.relative(workspace, candidate);
        return !relative.startsWith("..") && !path.isAbsolute(relative);
      }
    );

    // Only a picture this turn actually produced. Any tool output that merely
    // mentions an image filename (list_files, read_file, an old log line) used
    // to attach whatever file that name happened to point at — which is how the
    // model ended up "seeing" a screenshot from a previous run and sending it
    // back as if it had just taken it. If the file was not written during this
    // turn, it is not evidence of what just happened.
    const existing = candidates.find((candidate) => {
      try {
        const stat = fs.statSync(candidate);
        // a minute of slack absorbs filesystem timestamp granularity; a file
        // left over from an earlier run is far older than that.
        return stat.isFile() && stat.mtimeMs >= since - 60000;
      } catch {
        return false;
      }
    });
    if (!existing) continue;

    try {
      const upload = uploader || vision.uploadForClient;
      const ids = await upload(client, existing);
      // Uploading is only half of it: if this client cannot carry an image into
      // a request, the model must not be told it was sent one. Treat it as
      // blind so the describe-it-second-hand path runs instead.
      if (ids && ids.length && client && client.supportsImages === false) blind.push(named);
      else if (ids && ids.length) for (const id of ids) refs.push(id);
      else blind.push(named);
    } catch (err) {
      // An upload that fails must not take the turn down. But it must not be

      // silent either: the model would go on to describe a picture it never

      // received, which is exactly how "vision stopped working" presents itself

      // — confident, specific, and about something it cannot see.

      blind.push(named);
    }
  }

  return { refs, blind };
}

class Agent {
  // `opts.steerFile` is a path the agent checks between tool rounds. It is how a running subagent gets talked to. A parent writes a line into that file; on the next round the agent reads it and appends it to the instruction it is about to follow. That is the difference between firing a worker and *working with* one — without it, a long job can only be watched or killed, never corrected.

  constructor(client, userId, opts = {}) {
    this.steerFile = opts.steerFile || null;
    // a live channel, for the main turn: the bot pushes a message the person

    // sent while this turn was running, and it is picked up between tool rounds

    this.takeSteer = typeof opts.takeSteer === "function" ? opts.takeSteer : null;
    this.client = client;
    this.userId = userId;
    this.out = opts.out || (() => {});
    this.state = stateStore.ensureSession(userId);
  }

  save() {
    stateStore.save(this.userId, this.state);
  }

  remember(name = null) {
    return stateStore.remember(this.userId, this.state, name);
  }

  resetSession(sessionId = null) {
    this.state.session_id = sessionId;
    this.state.parent_message_id = null;
    this.state.sent_system = false;
    this.state.history = [];
    this.save();
  }

  async turn(message, refFileIds = null) {
    // Everything older than this is from an earlier turn. Used to keep the
    // model from being shown a picture that this turn did not just produce.
    const turnStart = Date.now();
    this.state.history.push({ role: "user", content: message });

    let pending = message;
    let replay = Boolean(this.state.needs_replay);
    let sendSystem = !this.state.sent_system && !replay;
    let repairs = 0;
    const files = [];
    const refs = Array.from(refFileIds || []);
    // images produced *during* this turn, attached to the following round

    let madeThisTurn = [];
    // set when a round was told about something the person said mid-job, so the

    // model's next text goes out immediately instead of at the end

    let answeringSteer = false;

    const rounds = config.maxRounds(this.userId);

    for (let roundIndex = 0; roundIndex < rounds; roundIndex += 1) {
      pruneOldToolResults(this.state.history);
      let delta;
      if (sendSystem) {
        // the prompt plus whatever memory survived the last wipe

        const system = prompt.firstMessage(
          prompt.systemPrompt(this.userId),
          this.userId
        );
        delta = `${system}\n\n[User]: ${pending}`;
      } else {
        delta = pending;
      }

      // when the server session was rebuilt, the whole transcript goes once

      if (replay) {
        delta = prompt.full(this.state, this.userId);
      }

      const sent = delta;
      // round 0 carries whatever came with the message. Later rounds carry the

      // pictures the tools just made, which is what lets the model look at its

      // own screenshot instead of guessing from the filename.

      const attach = (roundIndex === 0 || replay ? refs : []).concat(madeThisTurn);

      const result = await this.client.ask(
        delta,
        prompt.full(this.state, this.userId),
        this.state.session_id,
        this.state.parent_message_id,
        attach
      );

      const reply = result.text || "";
      // charge for what the person said and got back, not for the scaffolding.

      // `sent` carries the whole system prompt on the first round of a session

      // and the entire replayed transcript after a rebuild, so counting it

      // charged one message the whole hourly budget for typing "hi".

      if (!config.isAdmin(this.userId)) {
        quota.record(this.userId, (message || "").length, reply.length);
      }

      this.state.session_id = result.sessionId;
      this.state.parent_message_id = result.parentMessageId;

      if (sendSystem || result.fresh || replay) {
        this.state.sent_system = true;
      }
      sendSystem = false;
      replay = false;
      this.state.needs_replay = false;

      if (reply.startsWith("auth failed") || reply.startsWith("request failed")) {
        if (!this.state.session_id) {
          this.state.needs_replay = (this.state.history || []).length > 0;
        }
        this.save();
        return { text: reply, files };
      }

      let calls = toolcalls.parse(reply);


      if (!calls.length && toolcalls.looksLikeAttempt(reply) && repairs < MAX_REPAIRS) {
        repairs += 1;
        this.state.history.push({ role: "assistant", content: toolcalls.strip(reply) });
        pending = toolcalls.REPAIR_PROMPT;
        this.save();
        continue;
      }

      // "I'll get on it, let me check first" and then nothing. Not an answer.

      if (!calls.length && toolcalls.stalling(reply) && repairs < MAX_REPAIRS) {
        repairs += 1;
        this.state.history.push({ role: "assistant", content: toolcalls.strip(reply) });
        pending = toolcalls.NUDGE_PROMPT;
        this.save();
        continue;
      }

      if (!calls.length) {
        // A reply that still looks like a broken tool call after every repair
        // try is not an answer worth showing — it is the model's own invented
        // syntax (DSML, bare braces, etc.) leaking through. Say so plainly
        // instead of forwarding garbage.
        const gaveUp = toolcalls.looksLikeAttempt(reply) && repairs >= MAX_REPAIRS;
        const answer = gaveUp
          ? "Couldn't get a clean command out of that one — the model kept replying in a format I can't run. Try rephrasing, or ask again."
          : toolcalls.strip(reply) || reply;
        this.state.history.push({ role: "assistant", content: gaveUp ? toolcalls.strip(reply) : answer });
        this.save();
        return { text: answer, files };
      }

      // A round that carried a mid-work message: whatever the model said before

      // its tool calls is its reply to the person. Send it now — holding it

      // until the end of the job is exactly the delay they asked to remove.

      // Only when there are tool calls: if the round had none, that text is the

      // final answer and sending it here would say it twice.

      if (answeringSteer) {
        answeringSteer = false;
        const aside = toolcalls.strip(reply).trim();
        if (aside) {
          try {
            await this.out(aside);
          } catch {
            // the turn matters more than the aside

          }
        }
      }

      this.state.history.push({ role: "assistant", content: toolcalls.strip(reply) });

      const results = [];
      for (const call of calls) {
        const output = await tools.run(this.userId, call);
        const trimmed = String(output).slice(0, config.TOOL_RESULT_CAP);
        this.state.history.push({ role: "tool", content: trimmed });
        results.push([call.name, trimmed]);
        if (call.name === "send_file") files.push(output);

        // A picture this call produced becomes something the model can see on

        // the next round. If it cannot be attached, say so in the result rather

        // than letting the model describe a picture it never got.

        const seen = await imageRefsFrom(this.userId, trimmed, this.client, turnStart);
        if (seen.refs.length) {
          madeThisTurn = madeThisTurn.concat(seen.refs);
          // Say it, rather than hoping the model notices a file id in the

          // request. The failure this prevents is specific and quiet: a

          // screenshot is taken, the result mentions a filename, and the answer

          // is written from the filename.

          this.state.history[this.state.history.length - 1] = {
            role: "tool",
            content:
              trimmed +
              `\n[this image is attached to your next message — look at it before ` +
              `you answer. do not describe it from the filename.]`,
          };
        }
        if (seen.blind.length) {
          // The native attach failed. Second attempt: one throwaway session looks

          // at the file and reports in words. Second-hand is worse than seeing it

          // yourself, and far better than inventing what is in it.

          const described = [];
          for (const name of seen.blind) {
            const full = path.resolve(config.userWorkspace(this.userId), name);
            try {
              const text = await vision.describeViaSession(this.client, full);
              if (text) described.push(`${name}:\n${text}`);
            } catch {
              // both routes failed; say so below

            }
          }

          const note = described.length
            ? `\n[you could not be given ${seen.blind.join(", ")} directly. Another ` +
              `session looked at it and reported this — second-hand, so say so if it ` +
              `matters:\n\n${described.join("\n\n")}]`
            : `\n[you cannot see ${seen.blind.join(", ")} — the image could not be ` +
              `attached and could not be read either. Do not describe what is in it. ` +
              `Say you could not view it, and work from the text instead.]`;

          this.state.history[this.state.history.length - 1] = {
            role: "tool",
            content: trimmed + note,
          };
        }
      }

      // Anything the person said while this round was running becomes part of

      // the next instruction. Two channels feed it: a file, when this agent is

      // a subagent and the parent is a different process, and a callback, when

      // this is the main turn and the message arrived in the same process.

      
      // This is what makes "I can talk to it while it works" real rather than

      // a polite lie. Without it the only options are a queue the person waits

      // behind, or a message dropped on the floor.

      const said = [];
      if (this.steerFile) {
        try {
          const raw = fs.readFileSync(this.steerFile, "utf8").trim();
          if (raw) {
            said.push(raw);
            fs.writeFileSync(this.steerFile, "", "utf8");
          }
        } catch {
          // no channel, no steering

        }
      }
      if (this.takeSteer) {
        try {
          for (const line of this.takeSteer() || []) {
            const text = String(line || "").trim();
            if (text) said.push(text);
          }
        } catch {
          // a broken channel must not kill the turn

        }
      }

      let steer = "";
      if (said.length) {
        answeringSteer = true;
        steer =
          `\n\n[the person sent this while you were working]\n` +
          said.join("\n") +
          `\n\nAnswer them in one or two lines before your next tool call — say ` +
          `where the job has got to, then carry on. Do not restart the task and ` +
          `do not treat this as a new request unless they say so.`;
      }

      pending = prompt.toolResult(results) + steer;
      this.save();
    }

    this.save();
    return {
      text:
        "hit the tool-call ceiling before I got to an answer. " +
        "say continue and I'll pick it up from here.",
      files,
    };
  }

  ids() {
    return { sessionId: this.state.session_id, parentMessageId: this.state.parent_message_id };
  }

  history() {
    return Array.from(this.state.history || []);
  }
}

module.exports = { Agent, MAX_REPAIRS, imageRefsFrom, pruneOldToolResults };
