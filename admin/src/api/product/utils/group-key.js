"use strict";

const NON_GROUP_TARGETS = new Set(["api::weight.weight"]);

/** Keys in use, the most used first; ties go to the lowest key. */
const keyCandidates = (keys) => {
  const counts = new Map();
  for (const key of keys) {
    if (key !== null && key !== undefined && key !== "") {
      counts.set(Number(key), (counts.get(Number(key)) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort(([a, x], [b, y]) => y - x || a - b).map(([key]) => key);
};

module.exports = { NON_GROUP_TARGETS, keyCandidates };
