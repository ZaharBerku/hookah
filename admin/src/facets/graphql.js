"use strict";

const { errors } = require("@strapi/utils");
const { PRODUCT, facetFilter, withoutPath } = require("./paths");

const MAX_GROUPS = 12;
const MAX_VALUES = 200;
const CONCURRENCY = 6;

const isScalar = (value) =>
  typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));

async function mapLimit(items, limit, run) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function productFacets(strapi, { locale, filters, groups }, auth) {
  if (!Array.isArray(groups) || groups.length > MAX_GROUPS)
    throw new errors.ValidationError(`At most ${MAX_GROUPS} facet groups are allowed`);
  const valueCount = groups.reduce((sum, group) => sum + (group.values?.length ?? 0), 0);
  if (valueCount > MAX_VALUES)
    throw new errors.ValidationError(`At most ${MAX_VALUES} facet values are allowed`);

  const model = strapi.getModel(PRODUCT);
  const { mappers } = strapi.plugin("graphql").service("utils");
  const toQuery = (graphqlFilters) => mappers.graphQLFiltersToStrapiQuery(graphqlFilters, model);
  const base = filters ?? {};
  await strapi.contentAPI.validate.query({ filters: toQuery(base) }, model, { auth });

  const jobs = [{ filters: base }];
  for (const { field, values } of groups) {
    const rest = withoutPath(base, field);
    for (const value of values) {
      if (!isScalar(value)) throw new errors.ValidationError(`Invalid facet value for "${field}"`);
      jobs.push({ filters: { and: [rest, facetFilter(strapi, field, value)] } });
    }
  }

  const counts = await mapLimit(jobs, CONCURRENCY, (job) =>
    strapi.documents(PRODUCT).count({ locale, status: "published", filters: toQuery(job.filters) })
  );

  let index = 1;
  return {
    total: counts[0],
    groups: groups.map(({ field, values }) => ({
      field,
      counts: values.map((value) => ({ value, count: counts[index++] })),
    })),
  };
}

module.exports = (strapi) => ({
  typeDefs: `
    input ProductFacetGroupInput {
      field: String!
      values: [JSON!]!
    }
    type ProductFacetCount {
      value: JSON!
      count: Int!
    }
    type ProductFacetGroup {
      field: String!
      counts: [ProductFacetCount!]!
    }
    type ProductFacets {
      total: Int!
      groups: [ProductFacetGroup!]!
    }
    extend type Query {
      productFacets(
        locale: I18NLocaleCode!
        filters: ProductFiltersInput!
        groups: [ProductFacetGroupInput!]!
      ): ProductFacets!
    }
  `,
  resolvers: {
    Query: {
      productFacets(_, args, { state }) {
        if (state.auth?.strategy?.name !== "content-api-token")
          throw new errors.ForbiddenError();
        return productFacets(strapi, args, state.auth);
      },
    },
  },
  resolversConfig: {
    "Query.productFacets": {
      auth: { scope: ["api::product.product.find"] },
    },
  },
});

module.exports.productFacets = productFacets;
