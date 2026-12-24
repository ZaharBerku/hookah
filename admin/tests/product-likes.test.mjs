import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { MAX_LIKES } = require("../src/api/product/utils/likes.js");

const CHANGE_LIKES = `mutation ChangeProductLikes($odId: Int!, $delta: Int!) {
  changeProductLikesByOdId(odId: $odId, delta: $delta) { likes }
}`;

describe("likes delta on Strapi 5", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let f;
  let tokens;

  before(async () => {
    app = await startStrapi({ name: "product_likes", listen: true });
    strapi = app.strapi;
    f = createOrderFixtures(strapi);
    const token = async (type) =>
      (await strapi.service("admin::api-token").create({ name: `${type} ${randomUUID()}`, type, lifespan: null }))
        .accessKey;
    tokens = { full: await token("full-access"), readOnly: await token("read-only") };
  });
  after(() => app?.stop());

  const graphql = async (variables, token = tokens.full) => {
    const response = await fetch(`${app.url}/graphql`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ query: CHANGE_LIKES, variables }),
    });
    return { status: response.status, body: await response.json() };
  };

  const like = async (product, delta) => {
    const { body } = await graphql({ odId: product.odId, delta });
    assert.equal(body.errors, undefined, JSON.stringify(body.errors));
    return body.data.changeProductLikesByOdId.likes;
  };

  const snapshot = (product) =>
    f
      .products()
      .where("document_id", product.documentId)
      .orderBy("id")
      .select("id", "locale", "published_at", "likes", "number_of", "stock_base", "od_id", "composite_id", "product_od_id");

  const likesOf = async (product) => (await snapshot(product)).map((row) => Number(row.likes));

  const withoutLikes = (rows) => rows.map(({ likes, ...rest }) => rest);

  const setLikes = (product, likes) =>
    f.products().where("document_id", product.documentId).update({ likes });

  test("a like and an unlike change every locale and status row by one and nothing else", async () => {
    const coal = await f.catalog.coal();
    await setLikes(coal, 10);
    const before = await snapshot(coal);
    assert.equal(before.length, 4);
    assert.equal(await like(coal, 1), 11);
    assert.deepEqual(await likesOf(coal), [11, 11, 11, 11]);
    assert.equal(await like(coal, -1), 10);
    assert.deepEqual(await likesOf(coal), [10, 10, 10, 10]);
    assert.deepEqual(withoutLikes(await snapshot(coal)), withoutLikes(before));
  });

  test("likes stay between 0 and the upper bound, and a missing count counts as 0", async () => {
    const coal = await f.catalog.coal();
    await setLikes(coal, 0);
    assert.equal(await like(coal, -1), 0);
    await setLikes(coal, MAX_LIKES);
    assert.equal(await like(coal, 1), MAX_LIKES);
    await setLikes(coal, null);
    assert.equal(await like(coal, 1), 1);
    assert.deepEqual(await likesOf(coal), [1, 1, 1, 1]);
  });

  test("anything but a delta of 1 or -1, an unknown product or a token without product update is refused", async () => {
    const coal = await f.catalog.coal();
    await setLikes(coal, 5);
    const before = await snapshot(coal);
    for (const delta of [0, 2, -2, 5, 1.5, "1", null]) {
      const { body } = await graphql({ odId: coal.odId, delta });
      assert.ok(body.errors?.length, JSON.stringify(delta));
    }
    const unknown = await graphql({ odId: 999_999_999, delta: 1 });
    assert.equal(unknown.body.errors?.[0]?.extensions?.error?.name, "NotFoundError", JSON.stringify(unknown.body));
    const forbidden = await graphql({ odId: coal.odId, delta: 1 }, tokens.readOnly);
    assert.match(JSON.stringify(forbidden.body.errors), /Forbidden/i);
    const anonymous = await graphql({ odId: coal.odId, delta: 1 }, null);
    assert.deepEqual([anonymous.status, anonymous.body.errors?.[0].extensions.code], [401, "UNAUTHORIZED"]);
    assert.deepEqual(await snapshot(coal), before);
  });

  test("the absolute likes mutation and REST route no longer exist", async () => {
    const coal = await f.catalog.coal();
    await setLikes(coal, 5);
    const before = await snapshot(coal);
    const call = async (path, body) => {
      const response = await fetch(`${app.url}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tokens.full}` },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    const graphql = await call("/graphql", {
      query: `mutation { updateProductByOdId(odId: ${coal.odId}, data: { likes: 9 }) { __typename } }`,
    });
    assert.match(JSON.stringify(graphql.body.errors), /updateProductByOdId/);
    const rest = await call(`/api/product/updateProductByOdId/${coal.odId}`, { data: { likes: 9 } });
    assert.ok([404, 405].includes(rest.status), String(rest.status));
    assert.deepEqual(await snapshot(coal), before);
  });

  test("concurrent likes and unlikes are not lost", async () => {
    const coal = await f.catalog.coal();
    await setLikes(coal, 0);
    const counts = await Promise.all(Array.from({ length: 40 }, () => like(coal, 1)));
    assert.deepEqual([...counts].sort((a, b) => a - b), Array.from({ length: 40 }, (_, index) => index + 1));
    assert.deepEqual(await likesOf(coal), [40, 40, 40, 40]);
    await Promise.all([
      ...Array.from({ length: 30 }, () => like(coal, 1)),
      ...Array.from({ length: 15 }, () => like(coal, -1)),
    ]);
    assert.deepEqual(await likesOf(coal), [55, 55, 55, 55]);
  });

  test("a like waiting on a publish of the product reaches the rows the publish created", async () => {
    const coal = await f.catalog.coal();
    await setLikes(coal, 3);
    let ready;
    const started = new Promise((done) => (ready = done));
    let release;
    const gate = new Promise((done) => (release = done));
    const publish = strapi.db.transaction(async () => {
      await strapi.documents(PRODUCT_UID).publish({ documentId: coal.documentId, locale: "uk" });
      ready();
      await gate;
    });
    await started;
    const liked = like(coal, 1);
    let waited = false;
    for (const deadline = Date.now() + 5000; !waited && Date.now() < deadline; ) {
      const { rows } = await f.db.raw(
        "select count(*)::int as waiting from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()"
      );
      waited = rows[0].waiting > 0;
      if (!waited) await new Promise((done) => setTimeout(done, 5));
    }
    release();
    assert.ok(waited, "the like did not wait for the publish");
    await publish;
    assert.equal(await liked, 4);
    assert.deepEqual(await likesOf(coal), [4, 4, 4, 4]);
  });

  test("likes racing orders, admin saves and publishes of the same product move the stock and the likes exactly once each", async () => {
    const coal = await f.catalog.coal();
    await setLikes(coal, 0);
    await f.setStock(coal, 20);
    await f.products().where("document_id", coal.documentId).update({ stock_base: 20 });
    const documents = strapi.documents(PRODUCT_UID);
    const results = await Promise.allSettled([
      ...Array.from({ length: 20 }, () => like(coal, 1)),
      ...Array.from({ length: 5 }, () => f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }])),
      ...Array.from({ length: 3 }, (_, index) =>
        documents.update({ documentId: coal.documentId, locale: "uk", data: { descriptions: `edit ${index}` } })
      ),
      ...Array.from({ length: 3 }, () => documents.publish({ documentId: coal.documentId, locale: "*" })),
    ]);
    const failed = results.filter(({ status }) => status === "rejected").map(({ reason }) => reason.message);
    assert.deepEqual(failed, []);
    const rows = await snapshot(coal);
    assert.equal(rows.length, 4);
    assert.deepEqual([...new Set(rows.map((row) => Number(row.likes)))], [20]);
    assert.deepEqual([...new Set(rows.map((row) => Number(row.number_of)))], [15]);
    assert.ok(rows.every((row) => row.stock_base === row.number_of));
  });
});
