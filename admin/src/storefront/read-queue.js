"use strict";

const { performance } = require("node:perf_hooks");

function createReadQueue({ maxActive, maxWaiting, waitMs }) {
  let active = 0;
  const waiting = new Set();

  function release() {
    active--;
    for (const admit of waiting) {
      if (admit()) break;
    }
  }

  function acquire(response) {
    if (maxActive === 0 || response.destroyed) return false;
    if (active < maxActive) {
      active++;
      return true;
    }
    if (waiting.size >= maxWaiting) return false;

    return new Promise((resolve) => {
      const deadline = performance.now() + waitMs;
      const finish = (accepted) => {
        waiting.delete(admit);
        clearTimeout(timer);
        response.off("close", cancel);
        if (accepted) active++;
        resolve(accepted);
        return accepted;
      };
      const admit = () => finish(!response.destroyed && performance.now() < deadline);
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, waitMs);
      response.once("close", cancel);
      waiting.add(admit);
    });
  }

  return { acquire, release };
}

const MAX_WAIT_MS = 60_000;

// A queue limit from the environment, at most `max`; anything but a non-negative integer keeps the default.
function queueLimit(name, fallback, max = Number.MAX_SAFE_INTEGER) {
  const raw = process.env[name]?.trim();
  return raw && /^\d+$/.test(raw) ? Math.min(Number(raw), max) : fallback;
}

module.exports = { createReadQueue, queueLimit, MAX_WAIT_MS };
