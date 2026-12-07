"use strict";

const { createRequire } = require("node:module");
const pluginRequire = createRequire(require.resolve("@strapi/plugin-graphql/package.json"));
const { GraphQLError } = pluginRequire("graphql");

function trackCatalogFields(response) {
  let active = 0;
  let closing = false;
  const drained = Promise.withResolvers();

  return {
    start() {
      if (closing || response.destroyed) throw new GraphQLError("Catalog read has ended");
      active++;
      return () => {
        if (--active === 0 && closing) drained.resolve();
      };
    },
    async finish() {
      closing = true;
      if (active) await drained.promise;
    },
  };
}

const catalogExecution = {
  async requestDidStart({ contextValue }) {
    const fields = contextValue.state.catalogFields;
    if (!fields) return;
    return {
      async didResolveOperation({ operation }) {
        if (operation.operation !== "query") {
          throw new GraphQLError("Only queries are accepted for catalog reads", {
            extensions: { code: "BAD_REQUEST", http: { status: 400 } },
          });
        }
      },
      async executionDidStart() {
        return { willResolveField: fields.start };
      },
    };
  },
};

module.exports = { catalogExecution, trackCatalogFields };
