import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

import { SKIP_REASON, TEST_PG_URL, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  TABLE,
  ensureCatalogState,
  normalizeChange,
  productNumbers,
  publishCatalog,
  readCatalogState,
} = require("../src/storefront/catalog-state.js");

test("change lists keep known product numbers and fall back to a full refresh", () => {
  assert.deepEqual(normalizeChange({ products: [{ odId: 5, compositeId: "5-a" }, { odId: 5, compositeId: "5-a" }] }), {
    products: [{ odId: 5, compositeId: "5-a" }],
  });
  assert.deepEqual(normalizeChange({ products: [{ compositeId: "808" }] }), {
    products: [{ compositeId: "808" }],
  });
  assert.deepEqual(normalizeChange({ products: [{ odId: 809, compositeId: "808" }] }), {
    products: [{ odId: 809, compositeId: "808" }],
  });
  for (const change of [
    undefined,
    {},
    { all: true },
    { products: [] },
    { products: [{ compositeId: "no-number" }] },
    { products: [{}] },
    { products: Array.from({ length: 201 }, (_, index) => ({ odId: index + 1 })) },
  ]) {
    assert.deepEqual(normalizeChange(change), { all: true }, JSON.stringify(change));
  }
  assert.deepEqual(productNumbers([{ odId: 809, compositeId: "808" }, { compositeId: "0012-x" }]), [12, 808, 809]);
});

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

describe("storefront publication state in PostgreSQL", { skip: SKIP_REASON }, () => {
  test("the state survives restarts, and a lost or restored row never reuses a publication token", async () => {
    const first = await startStrapi({ name: "catalog_state" });
    const url = process.env.DATABASE_URL;
    let running = first.strapi;
    const tokens = new Set();
    const remember = (state) => {
      for (const history of [state.all, state.lists, ...Object.values(state.products)]) {
        for (const [, token] of history) tokens.add(token);
      }
    };
    try {
      const initial = await readCatalogState(running);
      assert.equal(initial.revision, 1);
      assert.deepEqual(initial.origin, initial.all[0]);
      remember(initial);
      await publishCatalog(running, { products: [{ odId: 3, compositeId: "3-a" }] });
      const { state: saved } = await publishCatalog(running, { all: true });
      remember(saved);
      await ensureCatalogState(running);
      assert.deepEqual(await readCatalogState(running), saved);
      await running.destroy();
      running = null;

      const second = await startStrapi({ name: "catalog_state_reboot", env: { DATABASE_URL: url } });
      running = second.strapi;
      assert.deepEqual(await readCatalogState(running), saved);
      const { state: continued } = await publishCatalog(running, { products: [{ odId: 4 }] });
      assert.equal(continued.revision, saved.revision + 1);
      assert.equal(continued.epoch, saved.epoch);
      remember(continued);

      const knex = running.db.connection;
      const restored = await knex(TABLE).first();
      const { state: replay } = await publishCatalog(running, { products: [{ odId: 4 }] });
      remember(replay);
      await knex(TABLE).update(restored);
      const { state: afterRestore } = await publishCatalog(running, { products: [{ odId: 4 }] });
      assert.equal(afterRestore.revision, replay.revision);
      assert.equal(tokens.has(afterRestore.lists[0][1]), false);
      remember(afterRestore);

      await knex.schema.dropTable(TABLE);
      await running.destroy();
      running = null;
      const third = await startStrapi({ name: "catalog_state_lost", env: { DATABASE_URL: url } });
      running = third.strapi;
      const recreated = await readCatalogState(running);
      assert.equal(recreated.revision, 1);
      assert.notEqual(recreated.epoch, saved.epoch);
      assert.equal(tokens.has(recreated.origin[1]), false);
    } finally {
      await running?.destroy().catch(() => {});
      await dropDatabase(url);
    }
  });
});
