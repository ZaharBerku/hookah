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

/** The key most products of a group already use; ties go to the lowest key. */
const mostCommonKey = (keys) => {
  const counts = new Map();
  for (const key of keys) {
    if (key === null || key === undefined || key === "") {
      continue;
    }
    counts.set(Number(key), (counts.get(Number(key)) ?? 0) + 1);
  }
  const [best] = [...counts.entries()].sort(([a, x], [b, y]) => y - x || a - b);
  return best?.[0] ?? null;
};

module.exports = { NON_GROUP_TARGETS, groupFieldsOf, pickGroupField, mostCommonKey };
