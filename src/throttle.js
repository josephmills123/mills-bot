"use strict";

// One gate in front of every completion request. The rate limit is per account, not per user. Ten people talking at once share one budget, and a burst from one person starves everyone else. So every completion goes through here. It paces requests, and it backs off when the server says slow down, so the other users stop hammering a door that is already shut. The gate is keyed by account. Two separate accounts are two separate budgets on the server, so making them queue behind each other was invented latency: one person's own account was waiting on the shared pool's pacing even though nothing was shared.


const MIN_GAP_MS = 1600;
const MIN_GAP_SOLO_MS = 0;
const COOLDOWN_STEPS_MS = [20000, 45000, 90000, 150000];

const gates = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function slot(key) {
  let gate = gates.get(key);
  if (!gate) {
    gate = { lastCall: 0, cooldownUntil: 0, strikes: 0 };
    gates.set(key, gate);
  }
  return gate;
}

// Block until it is polite to make a request.

async function wait(key = "default", gap = MIN_GAP_MS) {
  for (;;) {
    const gate = slot(key);
    const now = Date.now();
    let delay = 0;

    if (now < gate.cooldownUntil) {
      delay = gate.cooldownUntil - now;
    } else if (gap && now - gate.lastCall < gap) {
      delay = gap - (now - gate.lastCall);
    } else {
      gate.lastCall = now;
      return 0;
    }

    await sleep(Math.min(delay, 5000));
  }
}

// A request came back with content. Clear the strike count.

function succeeded(key = "default") {
  const gate = slot(key);
  gate.strikes = 0;
  gate.cooldownUntil = 0;
}

// The server said slow down. Shut this account's gate for a while.

function rateLimited(key = "default") {
  const gate = slot(key);
  const step = COOLDOWN_STEPS_MS[Math.min(gate.strikes, COOLDOWN_STEPS_MS.length - 1)];
  gate.strikes += 1;
  gate.cooldownUntil = Math.max(gate.cooldownUntil, Date.now() + step);
  return step;
}

function coolingFor(key = "default") {
  return Math.max(0, slot(key).cooldownUntil - Date.now());
}

function stats() {
  const out = {};
  for (const [key, gate] of gates) {
    out[key] = {
      lastCall: gate.lastCall,
      cooldown: Math.max(0, gate.cooldownUntil - Date.now()),
      strikes: gate.strikes,
    };
  }
  return out;
}

function reset(key = null) {
  if (key === null) {
    gates.clear();
    return;
  }
  gates.delete(key);
}

module.exports = {
  wait,
  succeeded,
  rateLimited,
  coolingFor,
  stats,
  reset,
  MIN_GAP_MS,
  MIN_GAP_SOLO_MS,
};
