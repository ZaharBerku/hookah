import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { REVIEW_UID } = require("../src/reviews/content-types.js");
const { recalculateProductRating } = require("../src/reviews/rating.js");
const { productReviews } = require("../src/reviews/graphql.js");
const { productContentVersion } = require("../src/compatibility/editor-version.js");
const { readCatalogState } = require("../src/storefront/catalog-state.js");
const { storefrontNotifierIdle } = require("../src/storefront/refresh.js");
const productSchema = require("../src/api/product/content-types/product/schema.json");

const PHONE = "380960001385";

test("the rating fields of a product are read-only in the admin form", () => {
  for (const name of ["ratingAverage", "ratingCount"]) {
    assert.equal(productSchema.config.metadatas[name]?.edit?.editable, false, name);
  }
});

describe("reviews and product writes through the document service", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let f;
  let serial = 0;

  before(async () => {
    app = await startStrapi({ name: "review_documents" });
    strapi = app.strapi;
    f = createOrderFixtures(strapi);
  });
  after(() => app?.stop());

  const reviews = () => f.db(strapi.db.metadata.get(REVIEW_UID).tableName);

  const addReview = async (product, overrides = {}) => {
    serial += 1;
    const row = await strapi.db.query(REVIEW_UID).create({
      data: {
        productOdId: product.odId,
        rating: 4,
        text: "Смак тримає довго",
        firstName: "Іван",
        lastName: "Петренко",
        phone: PHONE,
        dedupeKey: `${product.odId}:${PHONE}:${serial}`,
        hidden: false,
        ...overrides,
      },
    });
    await recalculateProductRating(strapi, product.odId);
    return row;
  };

  const ratingsOf = async (documentId) =>
    (await f.products().where("document_id", documentId).orderBy("id").select("rating_average", "rating_count")).map(
      (row) => [row.rating_average === null ? null : Number(row.rating_average), Number(row.rating_count)]
    );

  const settle = async () => {
    await strapi.db.settleTransactionHooks();
    await storefrontNotifierIdle(strapi);
  };

  const publicationOf = async (action) => {
    await settle();
    const before = await readCatalogState(strapi);
    await action();
    await settle();
    return { before, after: await readCatalogState(strapi) };
  };

  const assertProductPublished = ({ before, after }, product) => {
    assert.ok(after.revision > before.revision, "a publication was recorded");
    assert.deepEqual(after.all, before.all, "no full refresh");
    for (const key of [`c:${product.compositeId}`, `n:${product.odId}`]) {
      assert.ok(after.scopes[key]?.[0] > before.revision, key);
    }
  };

  describe("product writes leave the rating to reviews", () => {
    test("a clone starts without a rating", async () => {
      const coal = await f.catalog.coal();
      await addReview(coal, { rating: 5 });
      await addReview(coal, { rating: 4 });
      assert.deepEqual(new Set((await ratingsOf(coal.documentId)).map(String)), new Set(["4.5,2"]));

      const cloned = await strapi.documents(PRODUCT_UID).clone({ documentId: coal.documentId, data: {} });
      for (const entry of cloned.entries) {
        assert.equal(entry.ratingAverage, null);
        assert.equal(entry.ratingCount, 0);
      }
      const rows = await ratingsOf(cloned.documentId);
      assert.ok(rows.length > 0);
      assert.deepEqual(rows, rows.map(() => [null, 0]));
      const [{ od_id: odId }] = await f.products().where("document_id", cloned.documentId).select("od_id");
      assert.deepEqual(await productReviews(strapi, { odId }), { total: 0, average: null, reviews: [] });
      assert.deepEqual(new Set((await ratingsOf(coal.documentId)).map(String)), new Set(["4.5,2"]));
    });

    test("a save carrying the values the form loaded keeps the stored rating", async () => {
      const coal = await f.catalog.coal();
      const loaded = await strapi.documents(PRODUCT_UID).findOne({ documentId: coal.documentId, locale: "uk" });
      assert.equal(loaded.ratingAverage, null);
      assert.equal(loaded.ratingCount, 0);
      await addReview(coal, { rating: 5 });

      await strapi.documents(PRODUCT_UID).update({
        documentId: coal.documentId,
        locale: "uk",
        data: { price: 150, ratingAverage: loaded.ratingAverage, ratingCount: loaded.ratingCount },
      });
      await strapi.documents(PRODUCT_UID).update({
        documentId: coal.documentId,
        locale: "ru",
        data: { price: 150, ratingAverage: 1, ratingCount: 9 },
      });
      await strapi.documents(PRODUCT_UID).publish({ documentId: coal.documentId, locale: "*" });

      const rows = await ratingsOf(coal.documentId);
      assert.equal(rows.length, 4);
      assert.deepEqual(rows, rows.map(() => [5, 1]));
      const payload = await productReviews(strapi, { odId: coal.odId });
      assert.equal(payload.total, 1);
      assert.equal(payload.average, 5);
    });

    test("a new product ignores a rating sent on create", async () => {
      const { tobacco, image } = await f.sharedRecords();
      const created = await strapi.documents(PRODUCT_UID).create({
        locale: "uk",
        data: {
          name: "Rated on create",
          slug: `rated-on-create-${process.pid}`,
          price: 100,
          numberOf: 1,
          category: tobacco.documentId,
          previewImage: image.id,
          product: [{ __component: "products.coal" }],
          ratingAverage: 5,
          ratingCount: 3,
        },
      });
      assert.deepEqual(await ratingsOf(created.documentId), [[null, 0]]);
    });

    test("the editor content version does not change when only the rating changes", async () => {
      const coal = await f.catalog.coal();
      const draft = await strapi.db.query(PRODUCT_UID).findOne({
        where: { documentId: coal.documentId, locale: "uk", publishedAt: null },
        select: ["id", "updatedAt"],
      });
      const opened = await productContentVersion(strapi, draft);
      assert.equal(typeof opened, "string");
      await addReview(coal, { rating: 3 });
      assert.deepEqual((await ratingsOf(coal.documentId))[0], [3, 1]);
      assert.equal(await productContentVersion(strapi, draft), opened);
    });
  });

  describe("reviews are written only by buyers", () => {
    test("create and clone are refused and leave no row", async () => {
      const coal = await f.catalog.coal();
      const real = await addReview(coal, { rating: 2 });
      const count = async () => Number((await reviews().count({ count: "*" }))[0].count);
      const before = await count();

      await assert.rejects(
        strapi.documents(REVIEW_UID).create({
          data: {
            productOdId: coal.odId,
            rating: 5,
            text: "invented",
            firstName: "X",
            lastName: "Y",
            phone: "380000000000",
            dedupeKey: `invented-${coal.odId}`,
          },
        }),
        { name: "ValidationError" }
      );
      await assert.rejects(
        strapi.documents(REVIEW_UID).clone({ documentId: real.documentId, data: { dedupeKey: `copy-${coal.odId}` } }),
        { name: "ValidationError" }
      );

      assert.equal(await count(), before);
      assert.deepEqual(await ratingsOf(coal.documentId), [
        [2, 1],
        [2, 1],
        [2, 1],
        [2, 1],
      ]);
    });

    test("an update changes only the hidden flag and refreshes the rating and the product pages", async () => {
      const coal = await f.catalog.coal();
      await addReview(coal, { rating: 4 });
      const target = await addReview(coal, { rating: 2, phone: "380960001386" });
      assert.deepEqual((await ratingsOf(coal.documentId))[0], [3, 2]);

      const startedAt = Date.now();
      const hide = await publicationOf(() =>
        strapi.documents(REVIEW_UID).update({
          documentId: target.documentId,
          data: {
            rating: 5,
            text: "rewritten",
            phone: "380000000000",
            firstName: "Змінено",
            lastName: "Змінено",
            productOdId: coal.odId + 1,
            hiddenBy: "someone",
            groupChatId: "-1001000000999",
            hidden: true,
          },
        })
      );

      const hidden = await strapi.db.query(REVIEW_UID).findOne({ where: { id: target.id } });
      assert.equal(hidden.rating, 2);
      assert.equal(hidden.text, "Смак тримає довго");
      assert.equal(hidden.phone, "380960001386");
      assert.equal(hidden.firstName, "Іван");
      assert.equal(hidden.lastName, "Петренко");
      assert.equal(hidden.productOdId, coal.odId);
      assert.equal(hidden.groupChatId, null);
      assert.equal(hidden.hidden, true);
      assert.equal(hidden.hiddenBy, "адмінка");
      assert.ok(new Date(hidden.hiddenAt).getTime() >= startedAt - 1000);
      assert.deepEqual(await ratingsOf(coal.documentId), [
        [4, 1],
        [4, 1],
        [4, 1],
        [4, 1],
      ]);
      assertProductPublished(hide, coal);
      assert.deepEqual(
        (await productReviews(strapi, { odId: coal.odId })).reviews.map((review) => review.rating),
        [4]
      );

      await strapi.db.query(REVIEW_UID).update({ where: { id: target.id }, data: { hiddenBy: "Олег" } });
      await strapi.documents(REVIEW_UID).update({ documentId: target.documentId, data: { hidden: true } });
      assert.equal((await strapi.db.query(REVIEW_UID).findOne({ where: { id: target.id } })).hiddenBy, "Олег");

      const show = await publicationOf(() =>
        strapi.documents(REVIEW_UID).update({ documentId: target.documentId, data: { hidden: false } })
      );
      const shown = await strapi.db.query(REVIEW_UID).findOne({ where: { id: target.id } });
      assert.equal(shown.hidden, false);
      assert.equal(shown.hiddenBy, null);
      assert.equal(shown.hiddenAt, null);
      assert.deepEqual((await ratingsOf(coal.documentId))[0], [3, 2]);
      assertProductPublished(show, coal);
    });

    test("an update with a hidden value that is not a boolean changes nothing", async () => {
      const coal = await f.catalog.coal();
      const target = await addReview(coal, { rating: 2, hidden: true, hiddenBy: "Олег", hiddenAt: new Date("2026-12-18T10:00:00Z") });

      for (const value of ["true", 1, null, undefined]) {
        await strapi.documents(REVIEW_UID).update({ documentId: target.documentId, data: { hidden: value } });
        const row = await strapi.db.query(REVIEW_UID).findOne({ where: { id: target.id } });
        assert.equal(row.hidden, true, String(value));
        assert.equal(row.hiddenBy, "Олег", String(value));
        assert.equal(new Date(row.hiddenAt).toISOString(), "2026-12-18T10:00:00.000Z", String(value));
      }
      assert.deepEqual((await productReviews(strapi, { odId: coal.odId })).reviews, []);
    });

    test("a delete recalculates the rating from the remaining visible reviews", async () => {
      const coal = await f.catalog.coal();
      await addReview(coal, { rating: 5 });
      await addReview(coal, { rating: 1, phone: "380960001387", hidden: true });
      const removed = await addReview(coal, { rating: 2, phone: "380960001386" });
      assert.deepEqual((await ratingsOf(coal.documentId))[0], [3.5, 2]);

      const removal = await publicationOf(() => strapi.documents(REVIEW_UID).delete({ documentId: removed.documentId }));

      assert.equal(await strapi.db.query(REVIEW_UID).findOne({ where: { id: removed.id } }), null);
      assert.deepEqual(await ratingsOf(coal.documentId), [
        [5, 1],
        [5, 1],
        [5, 1],
        [5, 1],
      ]);
      assertProductPublished(removal, coal);
      const payload = await productReviews(strapi, { odId: coal.odId });
      assert.equal(payload.total, 1);
      assert.deepEqual(payload.reviews.map((review) => review.rating), [5]);
    });
  });
});
