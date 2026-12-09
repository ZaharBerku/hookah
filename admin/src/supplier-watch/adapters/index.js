"use strict";

const kalyanchikOpt = require("./kalyanchik-opt");

const ADAPTERS = Object.freeze({ [kalyanchikOpt.name]: kalyanchikOpt });
const ADAPTER_NAMES = Object.freeze(Object.keys(ADAPTERS));

const getAdapter = (name) => {
  if (!Object.hasOwn(ADAPTERS, name)) throw new Error(`unknown supplier adapter "${name}"`);
  return ADAPTERS[name];
};

module.exports = { ADAPTER_NAMES, getAdapter };
