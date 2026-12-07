"use strict";

const heightBucket = (cm) => {
  if (!Number.isInteger(cm) || cm < 1) return null;
  if (cm <= 20) return "to20";
  return cm <= 35 ? "from21to35" : "from36";
};

module.exports = { heightBucket };
