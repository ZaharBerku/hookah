"use strict";

// Keys are kept in the order of their last attempt, so a full limiter forgets the longest-idle key.
const createAttemptLimiter = ({ limit = 5, windowMs = 86_400_000, now = Date.now, maxKeys = 10_000 } = {}) => {
  const attempts = new Map();

  return {
    check(key) {
      const at = now();
      const times = (attempts.get(key) ?? []).filter((time) => time > at - windowMs);
      attempts.delete(key);
      const allowed = times.length < limit;
      if (allowed) times.push(at);
      while (attempts.size >= maxKeys) attempts.delete(attempts.keys().next().value);
      attempts.set(key, times);
      return allowed;
    },
    refund(key) {
      attempts.get(key)?.pop();
    },
  };
};

module.exports = { createAttemptLimiter };
