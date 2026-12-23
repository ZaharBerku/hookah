"use strict";

const { createRequire } = require("node:module");
const pluginRequire = createRequire(require.resolve("@strapi/plugin-graphql/package.json"));
const { GraphQLError, Kind } = pluginRequire("graphql");

const MAX_GRAPHQL_TOKENS = 4400;
const MAX_GRAPHQL_ALIASES = 120;
const MAX_GRAPHQL_FIELDS = 840;
const MAX_GRAPHQL_DEPTH = 15;

/** Walks every fragment once, so the time is linear however often a fragment is spread. */
function measureDocument(document) {
  const fragments = new Map();
  const problems = new Set();
  for (const definition of document.definitions) {
    if (definition.kind !== Kind.FRAGMENT_DEFINITION) continue;
    const name = definition.name.value;
    if (fragments.has(name)) problems.add(`There can be only one fragment named "${name}"`);
    fragments.set(name, definition);
  }
  const nothing = { aliases: 0, fields: 0, depth: 0 };
  const measured = new Map();

  const measure = (node) => {
    const total = { ...nothing };
    for (const selection of node.selectionSet?.selections ?? []) {
      const inner =
        selection.kind === Kind.FRAGMENT_SPREAD ? measureFragment(selection.name.value) : measure(selection);
      let { aliases, fields, depth } = inner;
      if (selection.kind === Kind.FIELD) {
        fields++;
        if (selection.alias) aliases++;
        // The plugin's depth limit does not look inside introspection fields either.
        if (selection.name.value.startsWith("__")) depth = 0;
        else if (selection.selectionSet) depth++;
      }
      total.aliases += aliases;
      total.fields += fields;
      total.depth = Math.max(total.depth, depth);
    }
    return total;
  };

  const measureFragment = (name) => {
    const known = measured.get(name);
    if (known) return known;
    if (measured.has(name)) {
      problems.add(`Cannot spread fragment "${name}" within itself`);
      return nothing;
    }
    const fragment = fragments.get(name);
    if (!fragment) {
      problems.add(`Unknown fragment "${name}"`);
      return nothing;
    }
    measured.set(name, null);
    const total = measure(fragment);
    measured.set(name, total);
    return total;
  };

  const total = { ...nothing };
  const add = ({ aliases, fields, depth }) => {
    total.aliases += aliases;
    total.fields += fields;
    total.depth = Math.max(total.depth, depth);
  };
  for (const definition of document.definitions) {
    if (definition.kind === Kind.OPERATION_DEFINITION) add(measure(definition));
  }
  // Validation walks fragments that no operation spreads too.
  for (const name of fragments.keys()) {
    if (!measured.has(name)) add(measureFragment(name));
  }
  return { ...total, problems: [...problems] };
}

/** Aliases and fields of all operations, a fragment counted once for every spread. */
function graphqlCost(document) {
  const { aliases, fields } = measureDocument(document);
  return { aliases, fields };
}

/** Why the document is refused, or an empty list. */
function graphqlRefusals(
  document,
  { maxAliases = MAX_GRAPHQL_ALIASES, maxFields = MAX_GRAPHQL_FIELDS, maxDepth = MAX_GRAPHQL_DEPTH } = {},
) {
  const { aliases, fields, depth, problems } = measureDocument(document);
  if (aliases > maxAliases) problems.push(`The document has more than ${maxAliases} aliases`);
  if (fields > maxFields) problems.push(`The document has more than ${maxFields} fields`);
  if (depth > maxDepth) problems.push(`The document nests deeper than ${maxDepth} levels`);
  return problems;
}

const refusalsOfStandIns = new WeakMap();

const graphqlCostRule = (limits) => (context) => ({
  Document(document) {
    for (const reason of refusalsOfStandIns.get(document) ?? graphqlRefusals(document, limits)) {
      context.reportError(new GraphQLError(reason));
    }
  },
});

/**
 * Apollo plugin. `graphql-depth-limit` expands every spread before any rule can report, so a refused
 * document is replaced before validation by an empty one, for which `graphqlCostRule` gives the reasons.
 */
const graphqlGuard = {
  async requestDidStart() {
    return {
      async validationDidStart(requestContext) {
        const reasons = graphqlRefusals(requestContext.document);
        if (reasons.length === 0) return;
        const standIn = { kind: Kind.DOCUMENT, definitions: [] };
        refusalsOfStandIns.set(standIn, reasons);
        requestContext.document = standIn;
      },
    };
  },
};

module.exports = {
  MAX_GRAPHQL_ALIASES,
  MAX_GRAPHQL_DEPTH,
  MAX_GRAPHQL_FIELDS,
  MAX_GRAPHQL_TOKENS,
  graphqlCost,
  graphqlCostRule,
  graphqlGuard,
  graphqlRefusals,
};
