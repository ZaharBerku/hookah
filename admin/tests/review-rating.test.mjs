import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { REVIEW_UID } = require("../src/reviews/content-types.js");
const { recalculateProductRating } = require("../src/reviews/rating.js");
const { changeLikesByOdId } = require("../src/api/product/utils/likes.js");

describe("product rating from reviews on Strapi 5", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let f;

  before(async () => {
    app = await startStrapi({ name: "review_rating" });
    strapi = app.strapi;
    f = createOrderFixtures(strapi);
  });
  after(() => app?.stop());

  const review = (product, rating, hidden = false) =>
    strapi.db.query(REVIEW_UID).create({
      data: {
        productOdId: product.odId,
        rating,
        hidden,
        text: "Добрий товар",
        firstName: "Іван",
        lastName: "Петренко",
        phone: "+380501234567",
        dedupeKey: randomUUID(),
      },
    });

  const snapshot = (product) =>
    f
      .products()
      .where("document_id", product.documentId)
      .orderBy("id")
      .select("id", "locale", "published_at", "name", "price", "number_of", "rating_average", "rating_count");

  const ratingsOf = async (product) =>
    (await snapshot(product)).map((row) => [
      row.rating_average === null ? null : Number(row.rating_average),
      Number(row.rating_count),
    ]);

  const withoutRating = (rows) => rows.map(({ rating_average, rating_count, ...rest }) => rest);

  test("the average of visible reviews lands on every row of the product", async () => {
    const coal = await f.catalog.coal();
    await review(coal, 5);
    await review(coal, 4);
    await review(coal, 1, true);
    const before = await snapshot(coal);
    assert.equal(before.length, 4);
    assert.deepEqual(await recalculateProductRating(strapi, coal.odId), { ratingAverage: 4.5, ratingCount: 2 });
    assert.deepEqual(await ratingsOf(coal), Array.from({ length: 4 }, () => [4.5, 2]));
    assert.deepEqual(withoutRating(await snapshot(coal)), withoutRating(before));
  });

  test("rounding keeps one decimal", async () => {
    const coal = await f.catalog.coal();
    for (const rating of [5, 4, 4]) await review(coal, rating);
    assert.deepEqual(await recalculateProductRating(strapi, coal.odId), { ratingAverage: 4.3, ratingCount: 3 });
    assert.deepEqual(await ratingsOf(coal), Array.from({ length: 4 }, () => [4.3, 3]));
  });

  test("a product without visible reviews has no average", async () => {
    const coal = await f.catalog.coal();
    await review(coal, 5);
    await recalculateProductRating(strapi, coal.odId);
    await f.db(strapi.db.metadata.get(REVIEW_UID).tableName).where("product_od_id", coal.odId).update({ hidden: true });
    assert.deepEqual(await recalculateProductRating(strapi, coal.odId), { ratingAverage: null, ratingCount: 0 });
    assert.deepEqual(await ratingsOf(coal), Array.from({ length: 4 }, () => [null, 0]));
  });

  test("a review without a hidden flag counts as visible", async () => {
    const coal = await f.catalog.coal();
    const { id } = await review(coal, 3);
    await f.db(strapi.db.metadata.get(REVIEW_UID).tableName).where({ id }).update({ hidden: null });
    assert.deepEqual(await recalculateProductRating(strapi, coal.odId), { ratingAverage: 3, ratingCount: 1 });
  });

  test("an unknown product is reported, not created", async () => {
    const count = async () => Number((await f.products().count({ count: "*" }))[0].count);
    const before = await count();
    assert.equal(await recalculateProductRating(strapi, 999_999_999), null);
    assert.equal(await count(), before);
  });

  test("likes still change after the helper was shared", async () => {
    const coal = await f.catalog.coal();
    assert.equal(await changeLikesByOdId(strapi, coal.odId, 1), 1);
    assert.deepEqual(
      (await f.products().where("document_id", coal.documentId).select("likes")).map((row) => Number(row.likes)),
      [1, 1, 1, 1]
    );
  });
});
