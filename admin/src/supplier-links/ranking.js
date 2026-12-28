"use strict";

const DEFAULT_PRIORITY = 100;
const LAST = Number.MAX_SAFE_INTEGER;

const priorityOf = (supplier) => {
  const priority = supplier?.priority;
  if (priority === null || priority === undefined || priority === "") return DEFAULT_PRIORITY;
  const number = Number(priority);
  return Number.isFinite(number) ? number : DEFAULT_PRIORITY;
};

// Lower priority number first, then the older supplier, then the older item.
const rankLinks = (links) =>
  [...links].sort(
    (a, b) =>
      priorityOf(a.supplier) - priorityOf(b.supplier) ||
      (a.supplier?.id ?? LAST) - (b.supplier?.id ?? LAST) ||
      (a.item?.id ?? LAST) - (b.item?.id ?? LAST)
  );

module.exports = { DEFAULT_PRIORITY, rankLinks };
