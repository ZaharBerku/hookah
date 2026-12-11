"use strict";

const batteryBucket = (mah) => {
  if (!Number.isInteger(mah) || mah < 1) return null;
  if (mah < 1000) return "to1000";
  return mah <= 1499 ? "from1000to1499" : "from1500";
};

const powerBucket = (w) => {
  if (!Number.isInteger(w) || w < 1) return null;
  if (w <= 20) return "to20";
  return w <= 40 ? "from21to40" : "from41";
};

module.exports = { batteryBucket, powerBucket };
