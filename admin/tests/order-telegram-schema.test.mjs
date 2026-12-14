import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

import { APP_DIR } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  ORDER_COMMENT_UID,
  ORDER_POST_UID,
  ORDER_TELEGRAM_UIDS,
} = require("../src/order-telegram/content-types.js");
const postSchema = require("../src/api/order-post/content-types/order-post/schema.json");
const commentSchema = require("../src/api/order-comment/content-types/order-comment/schema.json");

test("the Telegram collections have stable UIDs", () => {
  assert.equal(ORDER_POST_UID, "api::order-post.order-post");
  assert.equal(ORDER_COMMENT_UID, "api::order-comment.order-comment");
  assert.deepEqual(ORDER_TELEGRAM_UIDS, [ORDER_POST_UID, ORDER_COMMENT_UID]);
});

test("both collections keep one row each, without draft and publish", () => {
  assert.equal(postSchema.options.draftAndPublish, false);
  assert.equal(commentSchema.options.draftAndPublish, false);
});

test("an order post links to its order and holds one channel message", () => {
  const { attributes } = postSchema;
  assert.deepEqual(Object.keys(attributes).sort(), [
    "channelMessageId",
    "header",
    "order",
    "part",
    "text",
    "threadMessageId",
  ]);
  assert.deepEqual(attributes.order, {
    type: "relation",
    relation: "manyToOne",
    target: "api::order.order",
    inversedBy: "posts",
  });
  assert.equal(attributes.channelMessageId.type, "biginteger");
  assert.equal(attributes.channelMessageId.unique, true);
  assert.equal(attributes.threadMessageId.type, "biginteger");
  assert.equal(attributes.part.type, "integer");
  assert.equal(attributes.text.type, "text");
  assert.equal(attributes.header.type, "string");
});

test("an order comment links to its order and holds one discussion message", () => {
  const { attributes } = commentSchema;
  assert.deepEqual(Object.keys(attributes).sort(), [
    "anonymous",
    "authorId",
    "authorName",
    "editedAt",
    "link",
    "media",
    "messageId",
    "order",
    "sentAt",
    "statusSet",
    "summary",
    "text",
  ]);
  assert.deepEqual(attributes.order, {
    type: "relation",
    relation: "manyToOne",
    target: "api::order.order",
    inversedBy: "comments",
  });
  assert.equal(attributes.messageId.type, "biginteger");
  assert.equal(attributes.messageId.unique, true);
  assert.equal(attributes.authorId.type, "biginteger");
  assert.equal(attributes.anonymous.type, "boolean");
  assert.equal(attributes.anonymous.default, false);
  for (const name of ["authorName", "media", "link", "statusSet", "summary"]) {
    assert.equal(attributes[name].type, "string", name);
  }
  assert.equal(attributes.text.type, "text");
  assert.equal(attributes.sentAt.type, "datetime");
  assert.equal(attributes.editedAt.type, "datetime");
  assert.equal(commentSchema.config.settings.mainField, "summary");
  assert.equal(commentSchema.config.settings.defaultSortBy, "sentAt");
});

test("both collections ship a core controller and service and no REST routes", () => {
  for (const name of ["order-post", "order-comment"]) {
    for (const dir of ["controllers", "services"]) {
      assert.ok(existsSync(join(APP_DIR, "src/api", name, dir, `${name}.js`)), `${name} ${dir}`);
    }
    assert.equal(existsSync(join(APP_DIR, "src/api", name, "routes")), false, `${name} must not expose REST routes`);
  }
});
