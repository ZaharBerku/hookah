import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { APP_DIR, SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { REVIEW_UID } = require("../src/reviews/content-types.js");
const reviewSchema = require("../src/api/review/content-types/review/schema.json");
const productSchema = require("../src/api/product/content-types/product/schema.json");

test("the review type has a stable UID and ships no REST routes", () => {
  assert.equal(REVIEW_UID, "api::review.review");
  for (const dir of ["controllers", "services"]) {
    assert.ok(existsSync(join(APP_DIR, "src/api/review", dir, "review.js")), dir);
  }
  assert.equal(existsSync(join(APP_DIR, "src/api/review/routes")), false);
});

test("the review type keeps the phone, the order and the bot message private", () => {
  const { attributes } = reviewSchema;
  for (const name of ["phone", "dedupeKey", "order", "groupMessageId", "groupChatId", "messageText", "visibilityNote"]) {
    assert.equal(attributes[name].private, true, name);
  }
  assert.equal(reviewSchema.options.draftAndPublish, false);
  assert.equal(attributes.dedupeKey.unique, true);
  assert.equal(attributes.dedupeKey.column.unique, true);
});

test("a review holds one rated opinion about one product", () => {
  const { attributes } = reviewSchema;
  assert.equal(reviewSchema.collectionName, "reviews");
  assert.equal(attributes.productOdId.type, "integer");
  assert.equal(attributes.productOdId.required, true);
  assert.equal(attributes.rating.type, "integer");
  assert.equal(attributes.rating.min, 1);
  assert.equal(attributes.rating.max, 5);
  assert.equal(attributes.text.type, "text");
  assert.notEqual(attributes.text.required, true);
  for (const name of ["firstName", "lastName"]) {
    assert.equal(attributes[name].type, "string", name);
    assert.equal(attributes[name].required, true, name);
    assert.equal(attributes[name].maxLength, 50, name);
  }
  assert.equal(attributes.phone.required, true);
  assert.equal(attributes.dedupeKey.required, true);
  assert.equal(attributes.hidden.type, "boolean");
  assert.equal(attributes.hidden.default, false);
  assert.equal(attributes.hiddenBy.type, "string");
  assert.equal(attributes.hiddenAt.type, "datetime");
  assert.equal(attributes.groupMessageId.type, "biginteger");
  assert.equal(attributes.groupChatId.type, "string");
  assert.equal(attributes.messageText.type, "text");
  assert.deepEqual(attributes.order, {
    type: "relation",
    relation: "manyToOne",
    target: "api::order.order",
    private: true,
  });
});

test("an admin cannot edit what a buyer wrote or who hid it", () => {
  const locked = [
    "rating",
    "text",
    "firstName",
    "lastName",
    "phone",
    "productOdId",
    "dedupeKey",
    "order",
    "hiddenBy",
    "hiddenAt",
  ];
  const service = ["groupMessageId", "groupChatId", "messageText", "visibilityNote"];
  assert.deepEqual(Object.keys(reviewSchema.config.metadatas).sort(), [...locked, ...service].sort());
  for (const name of [...locked, ...service]) {
    assert.equal(reviewSchema.config.metadatas[name].edit.editable, false, name);
  }
  for (const name of service) {
    assert.equal(reviewSchema.config.metadatas[name].edit.visible, false, name);
    assert.equal(reviewSchema.config.metadatas[name].list.searchable, false, name);
    assert.equal(reviewSchema.config.metadatas[name].list.sortable, false, name);
  }
});

test("rating fields of a product are shared by its locales", () => {
  const { ratingAverage, ratingCount } = productSchema.attributes;
  assert.equal(ratingAverage.type, "decimal");
  assert.equal(ratingAverage.pluginOptions.i18n.localized, false);
  assert.equal(ratingCount.type, "integer");
  assert.equal(ratingCount.default, 0);
  assert.equal(ratingCount.pluginOptions.i18n.localized, false);
});

describe("review schema in Strapi", { skip: SKIP_REASON }, () => {
  let app;
  let token;

  const graphql = async (query) => {
    const response = await fetch(`${app.url}/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ query }),
    });
    const body = await response.json();
    assert.equal(body.errors, undefined, JSON.stringify(body.errors));
    return body.data;
  };

  before(async () => {
    app = await startStrapi({ name: "review_schema", listen: true, env: { GRAPHQL_INTROSPECTION: "true" } });
    token = (
      await app.strapi.service("admin::api-token").create({ name: "review schema", type: "full-access", lifespan: null })
    ).accessKey;
  });
  after(() => app?.stop());

  test("GraphQL has no review type or query of its own", async () => {
    const { __schema: schema } = await graphql(`{
      __schema {
        types { name fields { name } }
        queryType { fields { name } }
        mutationType { fields { name } }
      }
    }`);
    const names = schema.types.map((type) => type.name);
    assert.ok(names.includes("Product"));
    assert.ok(!names.includes("Review"));
    assert.ok(!names.includes("ReviewInput"));
    const queries = schema.queryType.fields.map((field) => field.name);
    assert.ok(!queries.includes("reviews"));
    assert.ok(!queries.some((name) => /^review(_|s_|$)/.test(name)));
    const mutations = schema.mutationType.fields.map((field) => field.name);
    assert.ok(!mutations.includes("createReview"));
    const product = schema.types.find((type) => type.name === "Product");
    const fields = product.fields.map((field) => field.name);
    assert.ok(fields.includes("ratingAverage"));
    assert.ok(fields.includes("ratingCount"));
  });
});
