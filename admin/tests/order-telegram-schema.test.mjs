import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";

import { APP_DIR } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  ORDER_CHANGE_UID,
  ORDER_INCOMING_UID,
  ORDER_REFRESH_UID,
  ORDER_SHIPMENT_REVIEW_UID,
  ORDER_COMMENT_UID,
  ORDER_POST_UID,
  ORDER_TELEGRAM_UIDS,
} = require("../src/order-telegram/content-types.js");
const postSchema = require("../src/api/order-post/content-types/order-post/schema.json");
const commentSchema = require("../src/api/order-comment/content-types/order-comment/schema.json");
const changeSchema = require("../src/api/order-change/content-types/order-change/schema.json");
const orderSchema = require("../src/api/order/content-types/order/schema.json");
const productSchema = require("../src/api/product/content-types/product/schema.json");

test("the Telegram collections have stable UIDs", () => {
  assert.equal(ORDER_POST_UID, "api::order-post.order-post");
  assert.equal(ORDER_COMMENT_UID, "api::order-comment.order-comment");
  assert.equal(ORDER_INCOMING_UID, "api::order-incoming.order-incoming");
  assert.equal(ORDER_REFRESH_UID, "api::order-refresh.order-refresh");
  assert.equal(ORDER_SHIPMENT_REVIEW_UID, "api::order-shipment-review.order-shipment-review");
  assert.equal(ORDER_CHANGE_UID, "api::order-change.order-change");
  assert.deepEqual(ORDER_TELEGRAM_UIDS, [
    ORDER_POST_UID,
    ORDER_COMMENT_UID,
    ORDER_CHANGE_UID,
    ORDER_INCOMING_UID,
    ORDER_REFRESH_UID,
    ORDER_SHIPMENT_REVIEW_UID,
  ]);
});

test("shipment reviews have no routes or public attributes and one current binding per slot", () => {
  const name = "order-shipment-review";
  const schema = require(`../src/api/${name}/content-types/${name}/schema.json`);
  assert.equal(schema.options.draftAndPublish, false);
  for (const plugin of ["content-manager", "content-type-builder"]) {
    assert.equal(schema.pluginOptions[plugin].visible, false);
  }
  for (const [field, attribute] of Object.entries(schema.attributes)) assert.equal(attribute.private, true, field);
  for (const field of ["activeKey", "token"]) assert.equal(schema.attributes[field].column.unique, true);
  assert.equal(existsSync(join(APP_DIR, "src/api", name, "routes")), false);
});

test("both collections keep one row each, without draft and publish", () => {
  assert.equal(postSchema.options.draftAndPublish, false);
  assert.equal(commentSchema.options.draftAndPublish, false);
  assert.equal(changeSchema.options.draftAndPublish, false);
});

test("an order post links to its order and holds one channel message", () => {
  const { attributes } = postSchema;
  assert.deepEqual(Object.keys(attributes).sort(), [
    "baseText",
    "channelId",
    "channelMessageId",
    "deliveryId",
    "header",
    "order",
    "part",
    "snapshot",
    "snapshotVersion",
    "text",
    "threadMessageId",
  ]);
  assert.deepEqual(attributes.order, {
    type: "relation",
    relation: "manyToOne",
    target: "api::order.order",
    inversedBy: "posts",
  });
  assert.equal(attributes.channelId.type, "biginteger");
  assert.equal(attributes.channelMessageId.type, "biginteger");
  assert.equal(attributes.channelMessageId.unique, true);
  assert.equal(attributes.threadMessageId.type, "biginteger");
  assert.equal(attributes.part.type, "integer");
  assert.equal(attributes.text.type, "text");
  assert.equal(attributes.header.type, "string");
  assert.equal(attributes.baseText.type, "text");
  assert.equal(attributes.snapshot.type, "json");
  assert.equal(attributes.snapshotVersion.type, "integer");
  assert.equal(attributes.deliveryId.type, "string");
  assert.deepEqual(orderSchema.attributes.notifyDelivery, {
    type: "json",
    private: true,
    configurable: false,
    visible: false,
  });
  for (const field of [
    attributes.channelId,
    attributes.snapshot,
    attributes.snapshotVersion,
    attributes.deliveryId,
  ]) {
    assert.equal(field.private, true);
    assert.equal(field.configurable, false);
    assert.equal(field.pluginOptions["content-manager"].visible, false);
  }
});

test("an order comment links to its order and holds one discussion message", () => {
  const { attributes } = commentSchema;
  assert.deepEqual(Object.keys(attributes).sort(), [
    "anonymous",
    "authorId",
    "authorName",
    "commandState",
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
  assert.equal(attributes.commandState.private, true);
  assert.equal(attributes.commandState.pluginOptions["content-manager"].visible, false);
  assert.equal(commentSchema.config.settings.mainField, "summary");
  assert.equal(commentSchema.config.settings.defaultSortBy, "sentAt");
});

test("both collections ship a core controller and service and no REST routes", () => {
  for (const name of ["order-post", "order-comment", "order-change"]) {
    for (const dir of ["controllers", "services"]) {
      assert.ok(existsSync(join(APP_DIR, "src/api", name, dir, `${name}.js`)), `${name} ${dir}`);
    }
    assert.equal(existsSync(join(APP_DIR, "src/api", name, "routes")), false, `${name} must not expose REST routes`);
  }
});

test("an order change links to its order and records one item change", () => {
  const { attributes } = changeSchema;
  assert.deepEqual(Object.keys(attributes).sort(), [
    "action",
    "authorId",
    "authorName",
    "changedAt",
    "commentMessageId",
    "compositeId",
    "discount",
    "name",
    "odId",
    "order",
    "position",
    "price",
    "quantity",
    "reason",
    "stockBefore",
    "stockEffect",
    "summary",
  ]);
  assert.deepEqual(attributes.order, {
    type: "relation",
    relation: "manyToOne",
    target: "api::order.order",
    inversedBy: "changes",
  });
  assert.deepEqual(attributes.action.enum, ["removed", "restored", "added"]);
  assert.deepEqual(attributes.reason.enum, ["client_refused", "supplier_out"]);
  assert.deepEqual(attributes.stockEffect.enum, [
    "returned",
    "consumed",
    "reserved",
    "none",
    "unmatched",
  ]);
  for (const name of ["position", "quantity", "odId", "discount", "stockBefore"]) {
    assert.equal(attributes[name].type, "integer", name);
  }
  for (const name of ["compositeId", "name", "authorName", "summary"]) {
    assert.equal(attributes[name].type, "string", name);
  }
  assert.equal(attributes.price.type, "decimal");
  assert.equal(attributes.authorId.type, "biginteger");
  assert.equal(attributes.commentMessageId.type, "biginteger");
  assert.notEqual(attributes.commentMessageId.unique, true);
  assert.equal(attributes.changedAt.type, "datetime");
  assert.equal(changeSchema.config.settings.mainField, "summary");
  assert.equal(changeSchema.config.settings.defaultSortBy, "changedAt");
});

test("the change log is read-only in the Content Manager", () => {
  assert.equal(changeSchema.config.settings.bulkable, false);
  const names = Object.keys(changeSchema.attributes).sort();
  assert.deepEqual(Object.keys(changeSchema.config.metadatas).sort(), names);
  for (const name of names) {
    assert.equal(changeSchema.config.metadatas[name].edit.editable, false, name);
  }
});

test("the restock hold stamp on a product is not localized and stays hidden", () => {
  const attribute = productSchema.attributes.restockHeldUntil;
  assert.equal(attribute.type, "datetime");
  assert.equal(attribute.pluginOptions.i18n.localized, false);
  assert.deepEqual(
    productSchema.config.metadatas.restockHeldUntil,
    productSchema.config.metadatas.stockBase
  );
  assert.equal(
    productSchema.config.metadatas.restockHeldUntil.edit.visible,
    false
  );
});
