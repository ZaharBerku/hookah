import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { REVIEW_UID } = require("../src/reviews/content-types.js");
const { recalculateProductRating } = require("../src/reviews/rating.js");

const QUERY = `query ProductReviews($odId: Int!, $start: Int, $limit: Int) {
  productReviews(odId: $odId, start: $start, limit: $limit) {
    total
    average
    reviews { id rating text firstName lastName createdAt }
  }
}`;

describe("product reviews over GraphQL on Strapi 5", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let f;
  let token;
  let readOnlyToken;

  before(async () => {
    app = await startStrapi({ name: "review_graphql", listen: true, env: { GRAPHQL_INTROSPECTION: "true" } });
    strapi = app.strapi;
    f = createOrderFixtures(strapi);
    const create = async (type) =>
      (await strapi.service("admin::api-token").create({ name: `${type} ${randomUUID()}`, type, lifespan: null }))
        .accessKey;
    token = await create("full-access");
    readOnlyToken = await create("read-only");
  });
  after(() => app?.stop());

  const request = async (query, variables, bearer = token) => {
    const response = await fetch(`${app.url}/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify({ query, variables }),
    });
    return response.json();
  };

  const reviewsOf = async (variables, bearer) => {
    const body = await request(QUERY, variables, bearer);
    assert.equal(body.errors, undefined, JSON.stringify(body.errors));
    return body.data.productReviews;
  };

  const addReview = (product, createdAt, extra = {}) =>
    strapi.db.query(REVIEW_UID).create({
      data: {
        productOdId: product.odId,
        rating: 5,
        text: "Добрий товар",
        firstName: "Іван",
        lastName: "Петренко",
        phone: "+380501234567",
        dedupeKey: randomUUID(),
        createdAt: new Date(createdAt),
        ...extra,
      },
    });

  test("city results require a visible review and a delivered order in that city", async () => {
    const coal = await f.catalog.coal();
    const tobacco = await f.catalog.bamboo();
    const addOrderReview = async (product, address, department, orderStatus, extra = {}) => {
      const order = await f.insertOrder({ address, department, status: orderStatus });
      return addReview(product, "2026-12-17T12:00:00.000Z", { order: order.id, ...extra });
    };
    const first = await addOrderReview(coal, "м. Харків, Харківська обл.", null, "Виконано");
    const second = await addOrderReview(coal, null, "Харьков, отделение №1", "Виконано");
    const third = await addOrderReview(coal, null, "Відділення №2 (м. Харків)", "Виконано");
    await addOrderReview(coal, null, "Відділення №3: Харківська, 12", "Виконано");
    await addOrderReview(coal, "Харків", null, "Виконано", { hidden: true });
    await addOrderReview(coal, "Харків", null, "Відправлено");
    await addOrderReview(coal, "Харків", null, "Скасовано");
    await addOrderReview(coal, "Харківське", null, "Виконано");
    await addOrderReview(coal, "Львів", "Харків, відділення №1", "Виконано");
    await addOrderReview(tobacco, "Харків", null, "Виконано");
    await addReview(coal, "2026-12-17T12:00:00.000Z");

    const query = `query CityReviews($locale: String!) {
      cityReviews(section: "coal", city: "kharkiv", locale: $locale) {
        id firstName text rating product
      }
    }`;
    for (const [locale, product] of [["uk", "Coal"], ["ru", "Уголь"]]) {
      const body = await request(query, { locale }, readOnlyToken);
      assert.equal(body.errors, undefined, JSON.stringify(body.errors));
      assert.deepEqual(body.data.cityReviews, [third, second, first].map(({ id }) => ({
        id: String(id),
        firstName: "Іван",
        text: "Добрий товар",
        rating: 5,
        product,
      })));
    }
    const body = await request(query, { locale: "uk" }, null);
    assert.ok(body.errors?.length);
    const privateFields = await request(`{ cityReviews(section: "coal", city: "kharkiv", locale: "uk") {
      lastName phone order { address }
    } }`, {}, readOnlyToken);
    assert.equal(privateFields.errors.length, 3);
  });

  test("visible reviews come newest first with the product rating", async () => {
    const coal = await f.catalog.coal();
    const oldest = await addReview(coal, "2026-12-14T10:00:00.000Z", { rating: 5, text: "Old" });
    await addReview(coal, "2026-12-15T10:00:00.000Z", { rating: 1, text: "Hidden", hidden: true });
    const newest = await addReview(coal, "2026-12-16T10:00:00.000Z", { rating: 4, text: "New" });
    await recalculateProductRating(strapi, coal.odId);

    const payload = await reviewsOf({ odId: coal.odId });
    assert.equal(payload.total, 2);
    assert.equal(payload.average, 4.5);
    assert.equal(typeof payload.average, "number");
    assert.deepEqual(
      payload.reviews.map((review) => review.id),
      [String(newest.id), String(oldest.id)]
    );
    assert.deepEqual(payload.reviews[0], {
      id: String(newest.id),
      rating: 4,
      text: "New",
      firstName: "Іван",
      lastName: "Петренко",
      createdAt: "2026-12-16T10:00:00.000Z",
    });
  });

  test("a review with a missing hidden flag is visible", async () => {
    const coal = await f.catalog.coal();
    const review = await addReview(coal, "2026-12-16T10:00:00.000Z");
    await f.db(strapi.db.metadata.get(REVIEW_UID).tableName).where("id", review.id).update({ hidden: null });
    const payload = await reviewsOf({ odId: coal.odId });
    assert.deepEqual(
      payload.reviews.map((entry) => entry.id),
      [String(review.id)]
    );
  });

  test("paging walks the list without repeats", async () => {
    const coal = await f.catalog.coal();
    for (let day = 1; day <= 7; day++) await addReview(coal, `2026-12-0${day}T10:00:00.000Z`);
    await recalculateProductRating(strapi, coal.odId);

    const first = await reviewsOf({ odId: coal.odId, start: 0, limit: 5 });
    const second = await reviewsOf({ odId: coal.odId, start: 5, limit: 5 });
    assert.equal(first.reviews.length, 5);
    assert.equal(second.reviews.length, 2);
    assert.equal(first.total, 7);
    const ids = [...first.reviews, ...second.reviews].map((review) => review.id);
    assert.equal(new Set(ids).size, 7);
  });

  test("reviews created in the same instant keep a stable order", async () => {
    const coal = await f.catalog.coal();
    const rows = [];
    for (let index = 0; index < 3; index++) rows.push(await addReview(coal, "2026-12-16T10:00:00.000Z"));
    const payload = await reviewsOf({ odId: coal.odId });
    assert.deepEqual(
      payload.reviews.map((review) => review.id),
      rows.map((row) => String(row.id)).reverse()
    );
  });

  test("the limit is capped", async () => {
    const coal = await f.catalog.coal();
    for (let index = 0; index < 22; index++) {
      await addReview(coal, new Date(Date.UTC(2026, 11, 1, 10, index)).toISOString());
    }
    const payload = await reviewsOf({ odId: coal.odId, limit: 500 });
    assert.equal(payload.reviews.length, 20);
    assert.equal((await reviewsOf({ odId: coal.odId, limit: 0 })).reviews.length, 1);
    assert.equal((await reviewsOf({ odId: coal.odId, start: -3, limit: 2 })).reviews.length, 2);
    assert.equal((await reviewsOf({ odId: coal.odId, start: 99999 })).reviews.length, 0);
    assert.equal((await reviewsOf({ odId: coal.odId, start: null, limit: null })).reviews.length, 5);
  });

  test("a product without reviews and an unknown product return an empty payload", async () => {
    const coal = await f.catalog.coal();
    assert.deepEqual(await reviewsOf({ odId: coal.odId }), { total: 0, average: null, reviews: [] });
    assert.deepEqual(await reviewsOf({ odId: 987654321 }), { total: 0, average: null, reviews: [] });
  });

  test("a product that is not published returns an empty payload", async () => {
    const draft = await f.createProduct({ name: "Draft with reviews", publish: false });
    await addReview(draft, "2026-12-16T10:00:00.000Z");
    await recalculateProductRating(strapi, draft.odId);
    assert.deepEqual(await reviewsOf({ odId: draft.odId }), { total: 0, average: null, reviews: [] });

    const withdrawn = await f.catalog.coal();
    await addReview(withdrawn, "2026-12-16T10:00:00.000Z");
    await recalculateProductRating(strapi, withdrawn.odId);
    assert.equal((await reviewsOf({ odId: withdrawn.odId })).total, 1);
    await strapi.documents("api::product.product").unpublish({ documentId: withdrawn.documentId, locale: "*" });
    assert.deepEqual(await reviewsOf({ odId: withdrawn.odId }), { total: 0, average: null, reviews: [] });
  });

  test("the reviews query never reads the phone or the bot message", async () => {
    const coal = await f.catalog.coal();
    await addReview(coal, "2026-12-16T10:00:00.000Z", { messageText: "Телефон: +380 50 123 45 67" });
    await recalculateProductRating(strapi, coal.odId);
    const query = strapi.db.query;
    const selects = [];
    strapi.db.query = function (uid) {
      const repository = query.call(this, uid);
      if (uid !== REVIEW_UID) return repository;
      return {
        ...repository,
        findMany: (params) => {
          selects.push(params?.select);
          return repository.findMany(params);
        },
      };
    };
    let payload;
    try {
      payload = await reviewsOf({ odId: coal.odId });
    } finally {
      strapi.db.query = query;
    }
    assert.equal(payload.reviews.length, 1);
    assert.equal(selects.length, 1);
    assert.ok(Array.isArray(selects[0]), "the query selects its columns");
    for (const column of ["phone", "messageText", "dedupeKey", "groupMessageId", "groupChatId"]) {
      assert.equal(selects[0].includes(column), false, column);
    }
  });

  test("reviews of another product do not leak in", async () => {
    const coal = await f.catalog.coal();
    const other = await f.catalog.coal();
    await addReview(other, "2026-12-16T10:00:00.000Z");
    assert.deepEqual((await reviewsOf({ odId: coal.odId })).reviews, []);
  });

  test("a review exposes nothing but the name, the rating, the text and the date", async () => {
    const body = await request(`{
      __type(name: "ProductReview") { fields { name } }
      payload: __type(name: "ProductReviewsPayload") { fields { name } }
    }`);
    assert.equal(body.errors, undefined, JSON.stringify(body.errors));
    assert.deepEqual(
      body.data.__type.fields.map((field) => field.name).sort(),
      ["createdAt", "firstName", "id", "lastName", "rating", "text"]
    );
    assert.deepEqual(
      body.data.payload.fields.map((field) => field.name).sort(),
      ["average", "reviews", "total"]
    );
  });

  test("a request without a token is refused", async () => {
    const coal = await f.catalog.coal();
    const body = await request(QUERY, { odId: coal.odId }, null);
    assert.ok(body.errors?.length, JSON.stringify(body));
    assert.match(JSON.stringify(body.errors), /Forbidden/);
    assert.equal(body.data?.productReviews ?? null, null);
  });

  test("a read-only catalog token can read reviews", async () => {
    const coal = await f.catalog.coal();
    assert.deepEqual(await reviewsOf({ odId: coal.odId }, readOnlyToken), { total: 0, average: null, reviews: [] });
  });
});
