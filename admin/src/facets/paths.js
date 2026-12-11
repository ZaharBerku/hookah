"use strict";

const { contentTypes, errors } = require("@strapi/utils");

const PRODUCT = "api::product.product";
const OPERATORS = new Set(["in", "eq", "gt", "gte", "lt", "lte", "contains", "containsi"]);
const NESTED = new Set(["relation", "component", "dynamiczone", "media"]);
const TEXT = new Set(["string", "text", "uid", "enumeration", "richtext", "email"]);
const NUMERIC = new Set(["integer", "biginteger", "float", "decimal"]);
const NUMBER_PATTERN = /^-?\d+(\.\d+)?$/;
const MULTI_SELECT = "plugin::multi-select.multi-select";

const invalid = (field) => new errors.ValidationError(`Invalid facet field "${field}"`);
const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isScalar = (value) =>
  typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));
const isNumeric = (value) =>
  (typeof value === "number" && Number.isFinite(value)) || (typeof value === "string" && NUMBER_PATTERN.test(value));

function facetLeaf(strapi, field) {
  const segments = typeof field === "string" ? field.split(".") : [];
  const operator = segments.pop();
  if (!segments.length || !OPERATORS.has(operator)) throw invalid(field);

  let model = strapi.getModel(PRODUCT);
  let attribute;
  segments.forEach((name, index) => {
    attribute = Object.hasOwn(model.attributes, name) ? model.attributes[name] : undefined;
    if (!attribute || contentTypes.isPrivateAttribute(model, name)) throw invalid(field);
    if (index === segments.length - 1) {
      if (NESTED.has(attribute.type)) throw invalid(field);
      return;
    }
    if (attribute.type === "relation" && attribute.target) model = strapi.getModel(attribute.target);
    else if (attribute.type === "component") model = strapi.getModel(attribute.component);
    else throw invalid(field);
    if (!model) throw invalid(field);
  });
  const searchable = TEXT.has(attribute.type) || attribute.customField === MULTI_SELECT;
  if (operator.startsWith("contains") && !searchable) throw invalid(field);
  return { segments, operator, type: attribute.type };
}

const sampleValue = (type) => (NUMERIC.has(type) ? 0 : type === "boolean" ? true : "sample");

function buildFilter({ segments, operator }, value) {
  const leaf = { [operator]: operator === "in" ? [value] : value };
  return segments.reduceRight((inner, name) => ({ [name]: inner }), leaf);
}

function facetFilter(strapi, field, value) {
  const leaf = facetLeaf(strapi, field);
  if (!isScalar(value) || (NUMERIC.has(leaf.type) && !isNumeric(value)))
    throw new errors.ValidationError(`Invalid facet value for "${field}"`);
  return buildFilter(leaf, value);
}

function sampleFacetFilter(strapi, field) {
  const leaf = facetLeaf(strapi, field);
  return buildFilter(leaf, sampleValue(leaf.type));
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

module.exports = { PRODUCT, facetFilter, sampleFacetFilter, withoutPath };
