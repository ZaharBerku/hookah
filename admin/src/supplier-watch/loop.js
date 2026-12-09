"use strict";

const errorMessage = (error) => String(error?.message ?? error);

// The next tick is scheduled only after the previous one ends, so ticks never overlap.
const createScheduler = ({
  tick,
  tickMs,
  startDelayMs = 0,
  label = "Supplier watch tick",
  log = () => {},
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) => {
  let timer = null;
  let stopped = true;
  let current = null;
  const schedule = (delay) => {
    if (stopped) return;
    timer = setTimer(run, delay);
    timer?.unref?.();
  };
  const run = async () => {
    timer = null;
    if (stopped) return;
    current = (async () => {
      try {
        await tick();
      } catch (error) {
        log(`${label} failed: ${errorMessage(error)}`);
      }
    })();
    await current;
    current = null;
    schedule(tickMs);
  };
  return {
    start() {
      if (!stopped) return;
      stopped = false;
      schedule(startDelayMs);
    },
    stop() {
      stopped = true;
      if (timer) clearTimer(timer);
      timer = null;
    },
    idle: () => current ?? Promise.resolve(),
    get running() {
      return !stopped;
    },
  };
};

module.exports = { createScheduler };
