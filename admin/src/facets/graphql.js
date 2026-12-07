"use strict";

const { errors } = require("@strapi/utils");
const { PRODUCT, facetFilter, sampleFacetFilter, withoutPath } = require("./paths");

const MAX_GROUPS = 12;
const MAX_VALUES = 200;
const CONCURRENCY = 4;
const GLOBAL_COUNT_LIMIT = 8;
const CAPACITY_WAIT_MS = 5000;

function createCountLimiter(limit, waitMs) {
  let active = 0;
  const queue = [];
  const release = () => {
    const next = queue.shift();
    if (next) next.grant();
    else active--;
  };
  const acquire = (deadline, signal) => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (active < limit && !queue.length) {
      active++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const leave = (error) => {
        const index = queue.indexOf(waiter);
        if (index === -1) return;
        queue.splice(index, 1);
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        reject(error);
      };
      const onAbort = () => leave(signal.reason);
      const waiter = {
        grant() {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
      };
      const timer = setTimeout(
        () => leave(new errors.RateLimitError("Facet counts are busy, try again later")),
        Math.max(0, deadline - Date.now())
      );
      signal?.addEventListener("abort", onAbort, { once: true });
      queue.push(waiter);
    });
  };
  return {
    waitMs,
    get active() {
      return active;
    },
    get waiting() {
      return queue.length;
    },
    async run(task, { deadline = Date.now() + waitMs, signal } = {}) {
      await acquire(deadline, signal);
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}

const countLimiter = createCountLimiter(GLOBAL_COUNT_LIMIT, CAPACITY_WAIT_MS);

async function mapLimit(items, limit, run) {
  const results = new Array(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await run(items[index]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function productFacets(strapi, { locale, filters, groups }, auth, options = {}) {
  const {
    limiter = countLimiter,
    count = (params) => strapi.documents(PRODUCT).count(params),
  } = options;
  if (!Array.isArray(groups) || groups.length > MAX_GROUPS)
    throw new errors.ValidationError(`At most ${MAX_GROUPS} facet groups are allowed`);
  const valueCount = groups.reduce((sum, group) => sum + (group.values?.length ?? 0), 0);
  if (valueCount > MAX_VALUES)
    throw new errors.ValidationError(`At most ${MAX_VALUES} facet values are allowed`);

  const model = strapi.getModel(PRODUCT);
  const { mappers } = strapi.plugin("graphql").service("utils");
  const toQuery = (graphqlFilters) => mappers.graphQLFiltersToStrapiQuery(graphqlFilters, model);
  const validate = (graphqlFilters) =>
    strapi.contentAPI.validate.query({ filters: toQuery(graphqlFilters) }, model, { auth });
  const base = filters ?? {};
  await validate(base);
  for (const field of new Set(groups.map((group) => group.field))) await validate(sampleFacetFilter(strapi, field));

  const jobs = new Map([["", base]]);
  const keys = groups.map(({ field, values }) => {
    const rest = withoutPath(base, field);
    return values.map((value) => {
      const key = JSON.stringify([field, value]);
      if (!jobs.has(key)) jobs.set(key, { and: [rest, facetFilter(strapi, field, value)] });
      return key;
    });
  });

  const entries = [...jobs];
  const deadline = Date.now() + limiter.waitMs;
  const cancel = new AbortController();
  const results = await mapLimit(entries, CONCURRENCY, ([, jobFilters]) =>
    limiter.run(() => count({ locale, status: "published", filters: toQuery(jobFilters) }), {
      deadline,
      signal: cancel.signal,
    })
  ).finally(() => cancel.abort());
  const counts = new Map(entries.map(([key], index) => [key, results[index]]));

  return {
    total: counts.get(""),
    groups: groups.map(({ field, values }, groupIndex) => ({
      field,
      counts: values.map((value, index) => ({ value, count: counts.get(keys[groupIndex][index]) })),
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
module.exports.mapLimit = mapLimit;
module.exports.createCountLimiter = createCountLimiter;
module.exports.countLimiter = countLimiter;
