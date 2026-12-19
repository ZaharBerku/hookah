"use strict";

const kalyanchikOpt = require("./kalyanchik-opt");
const kalyanchikRetail = require("./kalyanchik-retail");
const stormhookah = require("./stormhookah");

const ADAPTERS = Object.freeze({
  [kalyanchikOpt.name]: kalyanchikOpt,
  [stormhookah.name]: stormhookah,
  [kalyanchikRetail.name]: kalyanchikRetail,
});
const ADAPTER_NAMES = Object.freeze(Object.keys(ADAPTERS));

const getAdapter = (name) => {
  if (!Object.hasOwn(ADAPTERS, name)) throw new Error(`unknown supplier adapter "${name}"`);
  return ADAPTERS[name];
};

// An adapter whose items are whole models (each colour a separate item) exports `hasOptions: false`.
// A name not registered in this build keeps colour links, which then leave the stock alone.
const adapterHasOptions = (name) => !Object.hasOwn(ADAPTERS, name) || ADAPTERS[name].hasOptions !== false;

const adapterHasDealerCosts = (name) => Object.hasOwn(ADAPTERS, name) && typeof ADAPTERS[name].loadCosts === "function";

module.exports = { ADAPTER_NAMES, adapterHasDealerCosts, adapterHasOptions, getAdapter };
