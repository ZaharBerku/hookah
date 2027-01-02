import { buildSchema, graphqlSync, print } from "graphql";
import assert from "node:assert/strict";

const schema = buildSchema(`
  scalar ProductFiltersInput
  input Pagination { limit: Int, start: Int, page: Int, pageSize: Int }
  type Attributes { price: Float, discount: Int }
  type Product { attributes: Attributes }
  type Page { total: Int, pageCount: Int, page: Int, pageSize: Int }
  type Meta { pagination: Page }
  type Connection { data: [Product], meta: Meta }
  type Query {
    products_connection(locale: String!, filters: ProductFiltersInput, sort: [String], pagination: Pagination): Connection
  }
`);

const matches = (value, condition) =>
  Object.entries(condition).every(([key, target]) => {
    switch (key) {
      case "not":
        return !matches(value, target);
      case "or":
        return target.some((part) => matches(value, part));
      case "null":
        return (value == null) === target;
      case "eq":
        return value === target;
      case "lt":
        return value != null && value < target;
      case "lte":
        return value != null && value <= target;
      case "gt":
        return value != null && value > target;
      case "gte":
        return value != null && value >= target;
      case "startsWith":
        return value?.startsWith(target);
      default:
        return matches(value?.[key], target);
    }
  });

export const priceQuery = (rows, query, variables) => {
  const result = graphqlSync({
    schema,
    source: typeof query === "string" ? query : print(query),
    variableValues: variables,
    rootValue: {
      products_connection({ locale, filters, sort, pagination }) {
        assert.equal(locale, "uk");
        if (filters.discount?.gte === 1) {
          assert.deepEqual(sort, ["compositeId:asc"]);
        }
        const selected = rows.filter((row) => matches(row, filters));
        const [field, direction] = sort[0].split(":");
        selected.sort((a, b) => {
          const order = a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : 0;
          return direction === "desc" ? -order : order;
        });
        const pageSize = Math.min(250, pagination.pageSize ?? pagination.limit);
        const page = pagination.page ?? 1;
        const start = pagination.start ?? (page - 1) * pageSize;
        const total = selected.length;
        return {
          data: selected
            .slice(start, start + pageSize)
            .map((attributes) => ({ attributes })),
          meta: {
            pagination: {
              total,
              page,
              pageSize,
              pageCount: Math.ceil(total / pageSize)
            }
          }
        };
      }
    }
  });
  assert.ifError(result.errors?.[0]);
  return result.data;
};

const endpoint = (price) => ({
  data: price ? [{ attributes: { price } }] : []
});

export const priceData = (min, max = min, sales = []) => ({
  cheapest: endpoint(min),
  priciest: endpoint(max),
  discounted: {
    data: sales.map(([price, discount]) => ({
      attributes: { price, discount }
    })),
    meta: { pagination: { page: 1, total: sales.length } }
  }
});

export const priceServer = (read) => ({
  cachedCatalog: (_key, load) => load(),
  fetchCatalogData: (query, variables) => read({ query, variables })
});
