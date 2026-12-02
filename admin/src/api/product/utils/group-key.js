"use strict";

const NON_GROUP_TARGETS = new Set(["api::weight.weight"]);

const groupFieldsOf = (component) =>
  Object.entries(component?.attributes ?? {})
    .filter(([, attribute]) => attribute.type === "relation" && !NON_GROUP_TARGETS.has(attribute.target))
    .map(([name, attribute]) => ({ name, target: attribute.target }));

const pickGroupField = (fields, component, categoryName) =>
  fields.find(({ name }) => name === categoryName && component[name]) ??
  fields.find(({ name }) => component[name]) ??
  null;

/** Keys in use, the most used first; ties go to the lowest key. */
const keyCandidates = (keys) => {
  const counts = new Map();
  for (const key of keys) {
    if (key !== null && key !== undefined && key !== "") {
      counts.set(Number(key), (counts.get(Number(key)) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort(([a, x], [b, y]) => y - x || a - b).map(([key]) => key);
};

const mostCommonKey = (keys) => keyCandidates(keys)[0] ?? null;

module.exports = { NON_GROUP_TARGETS, groupFieldsOf, pickGroupField, keyCandidates, mostCommonKey };
