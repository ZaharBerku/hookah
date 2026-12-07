"use strict";

const { contentTypes, errors } = require("@strapi/utils");

const PRODUCT = "api::product.product";
const OPERATORS = new Set(["in", "eq", "gt", "gte", "lt", "lte", "contains", "containsi"]);
const NESTED = new Set(["relation", "component", "dynamiczone", "media"]);

const invalid = (field) => new errors.ValidationError(`Invalid facet field "${field}"`);
const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function facetFilter(strapi, field, value) {
  const segments = typeof field === "string" ? field.split(".") : [];
  const operator = segments.pop();
  if (!segments.length || !OPERATORS.has(operator)) throw invalid(field);

  let model = strapi.getModel(PRODUCT);
  segments.forEach((name, index) => {
    const attribute = Object.hasOwn(model.attributes, name) ? model.attributes[name] : undefined;
    if (!attribute || contentTypes.isPrivateAttribute(model, name)) throw invalid(field);
    const last = index === segments.length - 1;
    if (last) {
      if (NESTED.has(attribute.type)) throw invalid(field);
      return;
    }
    if (attribute.type === "relation" && attribute.target) model = strapi.getModel(attribute.target);
    else if (attribute.type === "component") model = strapi.getModel(attribute.component);
    else throw invalid(field);
    if (!model) throw invalid(field);
  });

  const leaf = { [operator]: operator === "in" ? [value] : value };
  return segments.reduceRight((inner, name) => ({ [name]: inner }), leaf);
}

function withoutPath(filters, field) {
  if (!isPlainObject(filters)) return {};
  const [head, ...rest] = field.split(".");
  const result = {};
  for (const [key, value] of Object.entries(filters)) {
    if (key !== head) {
      result[key] = structuredClone(value);
      continue;
    }
    if (!rest.length) continue;
    if (!isPlainObject(value)) {
      result[key] = structuredClone(value);
      continue;
    }
    const pruned = withoutPath(value, rest.join("."));
    if (Object.keys(pruned).length) result[key] = pruned;
  }
  return result;
}

module.exports = { PRODUCT, facetFilter, withoutPath };
