import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const { timeLeft, runCountdown, SWIPE_SALE_ENDS_AT } = createLoader({})(
  resolve(src, "componets/organisms/MainSlider/countdown.ts")
);

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

test("the Swipe sale ends when 31 January is over in Kyiv", () => {
  assert.equal(
    new Date(SWIPE_SALE_ENDS_AT).toISOString(),
    "2027-01-31T22:00:00.000Z"
  );
  const kyiv = new Intl.DateTimeFormat("uk-UA", {
    timeZone: "Europe/Kyiv",
    dateStyle: "short",
    timeStyle: "medium"
  });
  assert.equal(kyiv.format(SWIPE_SALE_ENDS_AT - SECOND), "31.01.27, 23:59:59");
  assert.equal(kyiv.format(SWIPE_SALE_ENDS_AT), "01.02.27, 00:00:00");
});

test("the time left splits into days, hours, minutes and seconds", () => {
  const end = Date.UTC(2027, 0, 31, 22);
  assert.deepEqual(
    timeLeft(end, end - (30 * DAY + 23 * HOUR + 59 * MINUTE + 58 * SECOND)),
    { days: 30, hours: 23, minutes: 59, seconds: 58 }
  );
  assert.deepEqual(timeLeft(end, end - DAY), {
    days: 1,
    hours: 0,
    minutes: 0,
    seconds: 0
  });
  assert.deepEqual(timeLeft(end, end - HOUR + 1), {
    days: 0,
    hours: 1,
    minutes: 0,
    seconds: 0
  });
});

test("a started second counts as left and the end leaves nothing", () => {
  const end = Date.UTC(2027, 0, 31, 22);
  assert.deepEqual(timeLeft(end, end - 1), {
    days: 0,
    hours: 0,
    minutes: 0,
    seconds: 1
  });
  assert.equal(timeLeft(end, end), null);
  assert.equal(timeLeft(end, end + DAY), null);
});

const fakeClock = (start) => {
  let now = start;
  let tick;
  let stopped = 0;
  return {
    clock: {
      now: () => now,
      setInterval: (callback, delay) => {
        assert.equal(delay, SECOND);
        tick = callback;
        return "timer";
      },
      clearInterval: (id) => {
        assert.equal(id, "timer");
        stopped += 1;
        tick = undefined;
      }
    },
    advance: (ms) => {
      now += ms;
      tick?.();
    },
    stopped: () => stopped,
    running: () => tick !== undefined
  };
};

test("the countdown reports at once, every second, and stops at the end", () => {
  const end = Date.UTC(2027, 0, 31, 22);
  const fake = fakeClock(end - 2 * SECOND);
  const seen = [];
  runCountdown(end, (left) => seen.push(left?.seconds ?? null), fake.clock);
  assert.deepEqual(seen, [2]);
  fake.advance(SECOND);
  assert.deepEqual(seen, [2, 1]);
  fake.advance(SECOND);
  assert.deepEqual(seen, [2, 1, null]);
  assert.equal(fake.stopped(), 1);
  assert.equal(fake.running(), false);
});

test("a countdown opened after the end reports nothing left and never ticks", () => {
  const end = Date.UTC(2027, 0, 31, 22);
  const fake = fakeClock(end + DAY);
  const seen = [];
  runCountdown(end, (left) => seen.push(left), fake.clock);
  assert.deepEqual(seen, [null]);
  assert.equal(fake.running(), false);
});

test("stopping the countdown ends the reports", () => {
  const end = Date.UTC(2027, 0, 31, 22);
  const fake = fakeClock(end - DAY);
  const seen = [];
  const stop = runCountdown(end, (left) => seen.push(left), fake.clock);
  stop();
  fake.advance(SECOND);
  assert.equal(seen.length, 1);
  assert.equal(fake.stopped(), 1);
});
