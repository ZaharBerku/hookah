"use strict";

const { batteryBucket, powerBucket } = require("./buckets");

const POD_UID = "api::pod.pod";
const ACTIONS = new Set(["create", "update", "clone"]);

const derive = (data, source, target, bucket) => {
  if (Object.hasOwn(data, source)) {
    if (typeof data[source] === "string" && /^\d+$/.test(data[source])) {
      data[source] = Number(data[source]);
    }
    data[target] = bucket(data[source]);
  } else {
    delete data[target];
  }
};

const podBucketMiddleware = () => (context, next) => {
  const data = context.uid === POD_UID && ACTIONS.has(context.action) ? context.params.data : undefined;
  if (data) {
    derive(data, "batteryMah", "battery", batteryBucket);
    derive(data, "powerW", "power", powerBucket);
  }
  return next();
};

module.exports = { podBucketMiddleware };
