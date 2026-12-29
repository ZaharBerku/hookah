"use strict";

const { usePurchasePrice } = require("./translations.uk.json");

const configurePromocodeEditor = async (strapi) => {
  const service = strapi.plugin("content-manager").service("content-types");
  const model = service.findContentType("api::promocode.promocode");
  const configuration = await service.findConfiguration(model);
  const next = structuredClone(configuration);
  const field = next.metadatas.usePurchasePrice;
  for (const view of [field.edit, field.list]) {
    if (!view.label || view.label === "usePurchasePrice") view.label = usePurchasePrice.label;
  }
  if (!field.edit.description) field.edit.description = usePurchasePrice.description;
  if (JSON.stringify(next) !== JSON.stringify(configuration)) await service.updateConfiguration(model, next);
};

module.exports = { configurePromocodeEditor };
