import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { REVIEW_UID } = require("../src/reviews/content-types.js");
const {
  reconcileProductRatings,
  recalculateProductRating,
  refreshReviewedProduct,
} = require("../src/reviews/rating.js");
const { changeLikesByOdId } = require("../src/api/product/utils/likes.js");
const { readCatalogState } = require("../src/storefront/catalog-state.js");
const { storefrontNotifierIdle } = require("../src/storefront/refresh.js");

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

  describe("repairs of a stale rating", () => {
    const reviewTable = () => f.db(strapi.db.metadata.get(REVIEW_UID).tableName);

    const settle = async () => {
      await strapi.db.settleTransactionHooks();
      await storefrontNotifierIdle(strapi);
    };

    const refreshedSince = (state, product) => (state.scopes[`c:${product.compositeId}`]?.[0] ?? 0);

    const captureErrors = () => {
      const original = strapi.log.error;
      const messages = [];
      strapi.log.error = (message) => messages.push(String(message));
      return { messages, restore: () => (strapi.log.error = original) };
    };

    const failTransactions = (times) => {
      const original = strapi.db.transaction;
      let left = times;
      strapi.db.transaction = (...args) => {
        if (left === 0) return original.apply(strapi.db, args);
        left -= 1;
        if (left === 0) strapi.db.transaction = original;
        return Promise.reject(new Error("connection reset"));
      };
      return () => (strapi.db.transaction = original);
    };

    test("a second attempt repairs a failed recalculation", async () => {
      const coal = await f.catalog.coal();
      await review(coal, 5);
      await settle();
      const before = await readCatalogState(strapi);
      const errors = captureErrors();
      const restore = failTransactions(1);
      try {
        await refreshReviewedProduct(strapi, coal.odId, { reviewId: 1, reason: "a new review" });
      } finally {
        restore();
        errors.restore();
      }
      await settle();
      assert.deepEqual(await ratingsOf(coal), Array.from({ length: 4 }, () => [5, 1]));
      assert.deepEqual(errors.messages, []);
      assert.ok(refreshedSince(await readCatalogState(strapi), coal) > before.revision);
    });

    test("two failed attempts are logged once and the storefront is still refreshed", async () => {
      const coal = await f.catalog.coal();
      await review(coal, 4);
      await settle();
      const before = await readCatalogState(strapi);
      const errors = captureErrors();
      const restore = failTransactions(2);
      try {
        await refreshReviewedProduct(strapi, coal.odId, { reviewId: 7, reason: "a new review" });
      } finally {
        restore();
        errors.restore();
      }
      await settle();
      assert.equal(errors.messages.length, 1);
      assert.match(errors.messages[0], /Review 7: the rating recalculation failed: connection reset/);
      assert.deepEqual(await ratingsOf(coal), Array.from({ length: 4 }, () => [null, 0]));
      assert.ok(refreshedSince(await readCatalogState(strapi), coal) > before.revision);

      assert.deepEqual(await reconcileProductRatings(strapi), [coal.odId]);
      await settle();
      assert.deepEqual(await ratingsOf(coal), Array.from({ length: 4 }, () => [4, 1]));
    });

    test("a startup check repairs only the products whose stored rating differs", async () => {
      const unrated = await f.catalog.coal();
      await review(unrated, 4);

      const allHidden = await f.catalog.coal();
      await review(allHidden, 5);
      await review(allHidden, 3);
      await recalculateProductRating(strapi, allHidden.odId);
      await reviewTable().where("product_od_id", allHidden.odId).update({ hidden: true });

      const correct = await f.catalog.coal();
      await review(correct, 5);
      await review(correct, 4);
      await review(correct, 4);
      await recalculateProductRating(strapi, correct.odId);

      const withoutOdId = await f.catalog.coal();
      await f.products().where("document_id", withoutOdId.documentId).update({ od_id: null, rating_count: 3 });

      assert.deepEqual(await ratingsOf(unrated), Array.from({ length: 4 }, () => [null, 0]));
      assert.deepEqual(await ratingsOf(allHidden), Array.from({ length: 4 }, () => [4, 2]));
      await settle();
      const before = await readCatalogState(strapi);

      const repaired = await reconcileProductRatings(strapi);
      await settle();
      const after = await readCatalogState(strapi);

      assert.deepEqual([...repaired].sort((a, b) => a - b), [unrated.odId, allHidden.odId].sort((a, b) => a - b));
      assert.deepEqual(await ratingsOf(unrated), Array.from({ length: 4 }, () => [4, 1]));
      assert.deepEqual(await ratingsOf(allHidden), Array.from({ length: 4 }, () => [null, 0]));
      assert.deepEqual(await ratingsOf(correct), Array.from({ length: 4 }, () => [4.3, 3]));
      assert.ok(refreshedSince(after, unrated) > before.revision);
      assert.ok(refreshedSince(after, allHidden) > before.revision);
      assert.equal(refreshedSince(after, correct), refreshedSince(before, correct));
      assert.deepEqual(
        (await f.products().where("document_id", withoutOdId.documentId).select("rating_count")).map((row) =>
          Number(row.rating_count)
        ),
        [3, 3, 3, 3]
      );
    });

    test("a startup check on matching ratings writes nothing and refreshes nothing", async () => {
      await reconcileProductRatings(strapi);
      await settle();
      const before = await readCatalogState(strapi);
      assert.deepEqual(await reconcileProductRatings(strapi), []);
      await settle();
      assert.equal((await readCatalogState(strapi)).revision, before.revision);
    });

    test("a stored count that disagrees between rows of one product is repaired", async () => {
      const coal = await f.catalog.coal();
      await review(coal, 5);
      await recalculateProductRating(strapi, coal.odId);
      const [first] = await f.products().where("od_id", coal.odId).orderBy("id").select("id");
      await f.products().where("id", first.id).update({ rating_count: 0, rating_average: null });
      assert.deepEqual(await reconcileProductRatings(strapi), [coal.odId]);
      await settle();
      assert.deepEqual(await ratingsOf(coal), Array.from({ length: 4 }, () => [5, 1]));
    });

    test("a failed startup check is logged and never rejects", async () => {
      const messages = [];
      const broken = {
        db: {
          metadata: {
            get: () => {
              throw new Error("pool is closed");
            },
          },
        },
        log: { error: (message) => messages.push(String(message)) },
      };
      assert.deepEqual(await reconcileProductRatings(broken), []);
      assert.equal(messages.length, 1);
      assert.match(messages[0], /pool is closed/);
    });
  });
});
