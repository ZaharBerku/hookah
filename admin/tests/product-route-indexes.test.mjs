import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, TEST_PG_URL, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);

const ROUTE_INDEXES = {
  products_composite_id_idx: "(composite_id)",
  products_od_id_idx: "(od_id)",
};

const PRODUCT_ROUTE_QUERY = `
  query GetProductRoute($locale: I18NLocaleCode!, $filters: ProductFiltersInput!) {
    products: products_connection(
      locale: $locale
      filters: $filters
      sort: "compositeId:asc"
      pagination: { page: 1, pageSize: 50 }
    ) {
      data { attributes { compositeId odId } }
      meta { pagination { total } }
    }
  }
`;

const routeIndexes = async (knex) => {
  const { rows } = await knex.raw(
    "select indexname, indexdef from pg_indexes where schemaname = current_schema() and tablename = 'products'"
  );
  return Object.fromEntries(
    rows
      .filter(({ indexname }) => indexname in ROUTE_INDEXES)
      .map(({ indexname, indexdef }) => [indexname, indexdef])
  );
};

const assertRouteIndexes = async (knex) => {
  const found = await routeIndexes(knex);
  assert.deepEqual(Object.keys(found).sort(), Object.keys(ROUTE_INDEXES).sort());
  for (const [name, columns] of Object.entries(ROUTE_INDEXES)) {
    assert.match(found[name], /^CREATE INDEX /, name);
    assert.ok(found[name].endsWith(`USING btree ${columns}`), found[name]);
  }
};

const dropDatabase = async (url) => {
  const { Client } = require("pg");
  const database = new URL(url).pathname.slice(1);
  const client = new Client({ connectionString: TEST_PG_URL });
  await client.connect();
  try {
    await client.query(`drop database if exists "${database}" with (force)`);
  } finally {
    await client.end();
  }
};

describe("product route lookups on Strapi 5", { skip: SKIP_REASON }, () => {
  let app;
  let token;
  let f;

  const graphql = async (variables) => {
    const response = await fetch(`${app.url}/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ query: PRODUCT_ROUTE_QUERY, variables }),
    });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.errors, undefined, JSON.stringify(body.errors));
    return body.data.products;
  };

  before(async () => {
    app = await startStrapi({ name: "product_route", listen: true });
    f = createOrderFixtures(app.strapi);
    token = (
      await app.strapi.service("admin::api-token-content-api").create({
        name: `route-${randomUUID()}`,
        description: "",
        type: "custom",
        lifespan: null,
        permissions: ["api::product.product.find"],
      })
    ).accessKey;
  });

  after(async () => {
    await app?.stop();
  });

  test("a new database gets non-unique indexes on compositeId and odId", async () => {
    await assertRouteIndexes(app.strapi.db.connection);
  });

  test("the route filters match published rows of one locale by compositeId or number", async () => {
    const both = await f.createProduct({ name: "Route both", ruName: "Маршрут" });
    const ukOnly = await f.createProduct({ name: "Route uk" });
    const draft = await f.createProduct({ name: "Route draft", publish: false });

    const uk = await graphql({
      locale: "uk",
      filters: {
        or: [{ compositeId: { eq: both.compositeId } }, { odId: { eq: ukOnly.odId } }],
      },
    });
    assert.deepEqual(
      uk.data.map(({ attributes }) => attributes),
      [both, ukOnly]
        .map(({ compositeId, odId }) => ({ compositeId, odId }))
        .sort((a, b) => (a.compositeId < b.compositeId ? -1 : 1))
    );
    assert.equal(uk.meta.pagination.total, 2);

    const ru = await graphql({
      locale: "ru",
      filters: { compositeId: { in: [both.compositeId, ukOnly.compositeId] } },
    });
    assert.deepEqual(
      ru.data.map(({ attributes }) => attributes.compositeId),
      [both.compositeId]
    );

    const hidden = await graphql({
      locale: "uk",
      filters: {
        or: [{ compositeId: { eq: draft.compositeId } }, { odId: { eq: draft.odId } }],
      },
    });
    assert.deepEqual(hidden, { data: [], meta: { pagination: { total: 0 } } });
  });
});

describe("product route indexes on an existing database", { skip: SKIP_REASON }, () => {
  test("a database synced by an earlier schema gets the indexes at the next boot", async () => {
    const first = await startStrapi({ name: "product_route_upgrade" });
    const url = process.env.DATABASE_URL;
    let firstRunning = true;
    let second;
    try {
      const knex = first.strapi.db.connection;
      for (const name of Object.keys(ROUTE_INDEXES)) {
        await knex.raw(`drop index if exists "${name}"`);
      }
      const stored = await knex("strapi_database_schema").first();
      const schema = typeof stored.schema === "string" ? JSON.parse(stored.schema) : stored.schema;
      for (const table of schema.tables) {
        table.indexes = table.indexes.filter(({ name }) => !(name in ROUTE_INDEXES));
      }
      await knex("strapi_database_schema")
        .where("id", stored.id)
        .update({ schema: JSON.stringify(schema), hash: "earlier-release" });
      assert.deepEqual(await routeIndexes(knex), {});
      firstRunning = false;
      await first.strapi.destroy();

      second = await startStrapi({ name: "product_route_upgrade_boot", env: { DATABASE_URL: url } });
      await assertRouteIndexes(second.strapi.db.connection);
    } finally {
      if (firstRunning) await first.strapi.destroy().catch(() => {});
      await second?.stop();
      await dropDatabase(url);
    }
  });
});
