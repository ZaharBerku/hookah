"use strict";

const { heightBucket } = require("./height");

const BONG_UID = "api::bong.bong";
const ACTIONS = new Set(["create", "update", "clone"]);

const bongHeightMiddleware = () => (context, next) => {
  const data = context.uid === BONG_UID && ACTIONS.has(context.action) ? context.params.data : undefined;
  if (data) {
    if (Object.hasOwn(data, "heightCm")) {
      data.height = heightBucket(data.heightCm);
    } else {
      delete data.height;
    }
  }
  return next();
};

module.exports = { bongHeightMiddleware };
