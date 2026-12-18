import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

import { createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, TEST_PG_URL, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { REVIEW_UID } = require("../src/reviews/content-types.js");
const { readCatalogState } = require("../src/storefront/catalog-state.js");
const { storefrontNotifierIdle } = require("../src/storefront/refresh.js");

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

const ratingsOf = async (strapi, odId) =>
  (
    await createOrderFixtures(strapi)
      .products()
      .where("od_id", odId)
      .orderBy("id")
      .select("rating_average", "rating_count")
  ).map((row) => [row.rating_average === null ? null : Number(row.rating_average), Number(row.rating_count)]);

const waitFor = async (check, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

describe("the rating check at startup", { skip: SKIP_REASON }, () => {
  test("a restart repairs a stored rating that differs from the visible reviews", async () => {
    const first = await startStrapi({ name: "review_reconcile" });
    const url = process.env.DATABASE_URL;
    let firstRunning = true;
    let second;
    try {
      const f = createOrderFixtures(first.strapi);
      const stale = await f.catalog.coal();
      const correct = await f.catalog.coal();
      await first.strapi.db.query(REVIEW_UID).create({
        data: {
          productOdId: stale.odId,
          rating: 5,
          hidden: false,
          text: "Добрий товар",
          firstName: "Іван",
          lastName: "Петренко",
          phone: "+380501234567",
          dedupeKey: randomUUID(),
        },
      });
      assert.deepEqual(await ratingsOf(first.strapi, stale.odId), Array.from({ length: 4 }, () => [null, 0]));
      await first.strapi.db.settleTransactionHooks();
      await storefrontNotifierIdle(first.strapi);
      const before = await readCatalogState(first.strapi);
      firstRunning = false;
      await first.strapi.destroy();

      second = await startStrapi({ name: "review_reconcile_boot", env: { DATABASE_URL: url } });
      const { strapi } = second;
      assert.ok(
        await waitFor(async () => (await ratingsOf(strapi, stale.odId)).every(([, count]) => count === 1)),
        "the stale rating was repaired"
      );
      await strapi.db.settleTransactionHooks();
      await storefrontNotifierIdle(strapi);
      assert.deepEqual(await ratingsOf(strapi, stale.odId), Array.from({ length: 4 }, () => [5, 1]));
      assert.deepEqual(await ratingsOf(strapi, correct.odId), Array.from({ length: 4 }, () => [null, 0]));
      const after = await readCatalogState(strapi);
      const scope = (state, product) => state.scopes[`c:${product.compositeId}`]?.[0] ?? 0;
      assert.ok(scope(after, stale) > before.revision, "the repaired product was refreshed");
      assert.equal(scope(after, correct), scope(before, correct), "the correct product was not refreshed");
    } finally {
      if (firstRunning) await first.strapi.destroy().catch(() => {});
      await second?.stop();
      await dropDatabase(url);
    }
  });
});
