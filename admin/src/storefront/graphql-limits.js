"use strict";

const { createRequire } = require("node:module");
const pluginRequire = createRequire(require.resolve("@strapi/plugin-graphql/package.json"));
const { GraphQLError, Kind } = pluginRequire("graphql");

const MAX_GRAPHQL_TOKENS = 3000;
const MAX_GRAPHQL_ALIASES = 120;
const MAX_GRAPHQL_FIELDS = 840;

/** Aliases and fields of all operations, a fragment counted once for every spread. */
function graphqlCost(document) {
  const fragments = new Map();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  }
  const costs = new Map();

  const costOf = (node) => {
    const total = { aliases: 0, fields: 0 };
    for (const selection of node.selectionSet?.selections ?? []) {
      if (selection.kind === Kind.FIELD) {
        total.fields++;
        if (selection.alias) total.aliases++;
      }
      const inner = selection.kind === Kind.FRAGMENT_SPREAD ? costOfFragment(selection.name.value) : costOf(selection);
      total.aliases += inner.aliases;
      total.fields += inner.fields;
    }
    return total;
  };

  const costOfFragment = (name) => {
    if (!costs.has(name)) {
      // A fragment that reaches itself adds nothing the second time; validation refuses it anyway.
      costs.set(name, { aliases: 0, fields: 0 });
      const fragment = fragments.get(name);
      if (fragment) costs.set(name, costOf(fragment));
    }
    return costs.get(name);
  };

  const total = { aliases: 0, fields: 0 };
  for (const definition of document.definitions) {
    if (definition.kind !== Kind.OPERATION_DEFINITION) continue;
    const { aliases, fields } = costOf(definition);
    total.aliases += aliases;
    total.fields += fields;
  }
  return total;
}

const graphqlCostRule =
  ({ maxAliases = MAX_GRAPHQL_ALIASES, maxFields = MAX_GRAPHQL_FIELDS } = {}) =>
  (context) => ({
    Document(document) {
      const { aliases, fields } = graphqlCost(document);
      if (aliases > maxAliases) context.reportError(new GraphQLError(`The document has more than ${maxAliases} aliases`));
      if (fields > maxFields) context.reportError(new GraphQLError(`The document has more than ${maxFields} fields`));
    },
  });

module.exports = { MAX_GRAPHQL_ALIASES, MAX_GRAPHQL_FIELDS, MAX_GRAPHQL_TOKENS, graphqlCost, graphqlCostRule };
