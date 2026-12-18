import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { PRODUCT_UID, captureErrorLogs, createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";
import { fakeClient } from "./support/telegram-client.mjs";

const require = createRequire(import.meta.url);
const { REVIEW_UID } = require("../src/reviews/content-types.js");
const { recalculateProductRating } = require("../src/reviews/rating.js");
const { parseReviewCommand, sendReviewMessage } = require("../src/reviews/telegram.js");
const { readOrderTelegramConfig } = require("../src/order-telegram/settings.js");
const { REPLIES } = require("../src/order-telegram/texts.js");
const { createUpdateHandler } = require("../src/order-telegram/handler.js");

const CHANNEL_ID = -1001000000001;
const GROUP_ID = -1001000000002;
const CONFIG = {
  botToken: "test-token",
  webhookSecret: "test-secret",
  channelId: String(CHANNEL_ID),
  groupId: String(GROUP_ID),
  publicUrl: "https://admin.example.test",
  timeoutMs: 1000,
};
const SHOP = "https://shop.example.test";
const NOW = new Date("2026-12-18T13:30:00Z");
const NOW_IN_KYIV = "18.12.2026 15:30";
const PHONE = "380960001385";
const ADMIN = { id: 501, is_bot: false, first_name: "Олег" };
const MEMBER = { id: 502, is_bot: false, first_name: "Ірина" };
const FOOTER = "Приховати: 🙈 у відповідь на це повідомлення. Повернути: 👁";

let app;
let strapi;
let f;
let client;
let handler;
let brand;
let serial = 0;
let nextId = 5000;

const newId = () => (nextId += 1);

before(async () => {
  app = await startStrapi({ name: "review_telegram" });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
});
after(() => app?.stop());

beforeEach(() => {
  strapi.config.set("order-telegram", { ...CONFIG });
  strapi.config.set("storefront.revalidateUrl", `${SHOP}/api/revalidate`);
  strapi.config.set("storefront.revalidateSecret", "");
  client = fakeClient();
  strapi.orderTelegramClient = client;
  handler = createUpdateHandler(strapi, { client, config: readOrderTelegramConfig(strapi), now: () => NOW });
});
afterEach(() => {
  delete strapi.orderTelegramClient;
});

const routedProduct = async () => {
  const { tobacco, image } = await f.sharedRecords();
  brand ??= await strapi
    .documents("api::brand.brand")
    .create({ data: { name: "Ember", slug: "ember" }, status: "published" });
  const name = `Кальян Ember ${++serial}`;
  const created = await strapi.documents(PRODUCT_UID).create({
    locale: "uk",
    status: "published",
    data: {
      name,
      slug: `review-telegram-${process.pid}-${serial}`,
      price: 100,
      discount: "0",
      numberOf: 2,
      likes: 0,
      category: tobacco.documentId,
      brand: brand.documentId,
      previewImage: image.id,
      product: [{ __component: "products.coal" }],
    },
  });
  const [row] = await f.rowsOf(created.documentId);
  return { documentId: created.documentId, odId: row.od_id, compositeId: row.composite_id, name };
};

const addReview = async (product, overrides = {}) => {
  const phone = overrides.phone ?? PHONE;
  const row = await strapi.db.query(REVIEW_UID).create({
    data: {
      productOdId: product.odId,
      rating: 4,
      text: "Смак тримає довго",
      firstName: "Іван",
      lastName: "Петренко",
      phone,
      dedupeKey: `${product.odId}:${phone}`,
      hidden: false,
      ...overrides,
    },
  });
  await recalculateProductRating(strapi, product.odId);
  return row;
};

const reviewRow = (review) => strapi.db.query(REVIEW_UID).findOne({ where: { id: review.id } });

const ratingOf = async (product) => {
  const rows = await f
    .products()
    .where("document_id", product.documentId)
    .select("rating_count", "rating_average");
  const ratings = new Set(rows.map((row) => `${row.rating_count}/${row.rating_average === null ? null : Number(row.rating_average)}`));
  assert.equal(ratings.size, 1, `every row of product ${product.odId} has one rating`);
  const [count, average] = [...ratings][0].split("/");
  return { count: Number(count), average: average === "null" ? null : Number(average) };
};

const callsOf = (method) => client.calls.filter((call) => call.method === method);

const postedReview = async (product, overrides) => {
  const review = await addReview(product, overrides);
  await sendReviewMessage(strapi, review, product);
  const stored = await reviewRow(review);
  client.calls.length = 0;
  return stored;
};

const answer = (stored, text, { from = ADMIN, edited = false, thread = false, reply = true } = {}) => {
  const messageId = Number(stored.groupMessageId);
  const message = {
    message_id: newId(),
    from,
    chat: { id: GROUP_ID, type: "supergroup" },
    date: 1797255000,
    ...(thread && { message_thread_id: messageId }),
    ...(reply && { reply_to_message: { message_id: messageId } }),
    text,
  };
  return edited
    ? { update_id: newId(), edited_message: { ...message, edit_date: 1797255060 } }
    : { update_id: newId(), message };
};

const handle = async (update) => {
  const outcome = await handler.handle(update);
  await strapi.db.settleTransactionHooks();
  return outcome;
};

const assertThumbsUp = (update) => {
  assert.deepEqual(
    callsOf("setMessageReaction").map((call) => call.params),
    [{ chat_id: GROUP_ID, message_id: update.message.message_id, reaction: [{ type: "emoji", emoji: "👍" }] }]
  );
};

test("a review command is 🙈 or 👁 at the start of the text", () => {
  assert.equal(parseReviewCommand("🙈"), "hide");
  assert.equal(parseReviewCommand("  🙈 спам"), "hide");
  assert.equal(parseReviewCommand("👁"), "show");
  assert.equal(parseReviewCommand("👁️"), "show");
  assert.equal(parseReviewCommand("\n👁️ повернути"), "show");
  assert.equal(parseReviewCommand("ховаємо 🙈"), null);
  assert.equal(parseReviewCommand(""), null);
  assert.equal(parseReviewCommand(undefined), null);
});

test("a new review is posted to the orders group with the phone and the product link", async () => {
  const product = await routedProduct();
  const review = await addReview(product);
  await sendReviewMessage(strapi, review, product);

  const sent = callsOf("sendMessage");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].params.chat_id, GROUP_ID);
  assert.equal(sent[0].params.parse_mode, undefined);
  const text = [
    "⭐ Новий відгук: 4 з 5",
    `Товар: ${product.name}`,
    `${SHOP}/uk/tobacco/ember/${product.compositeId}`,
    "Покупець: Іван Петренко",
    "Телефон: +380 96 000 13 85",
    "",
    "Смак тримає довго",
    "",
    FOOTER,
  ].join("\n");
  assert.equal(sent[0].params.text, text);
  const stored = await reviewRow(review);
  assert.equal(Number(stored.groupMessageId), sent[0].result.message_id);
  assert.equal(stored.messageText, text);
});

test("a review without text says so", async () => {
  strapi.config.set("storefront.revalidateUrl", "");
  const coal = await f.catalog.coal();
  const review = await addReview(coal, { text: null, rating: 2, firstName: "Ольга", lastName: "Коваль" });
  await sendReviewMessage(strapi, review, coal);

  assert.equal(
    callsOf("sendMessage")[0].params.text,
    [
      "⭐ Новий відгук: 2 з 5",
      `Товар: ${coal.name}`,
      "Покупець: Ольга Коваль",
      "Телефон: +380 96 000 13 85",
      "",
      "(без тексту)",
      "",
      FOOTER,
    ].join("\n")
  );
});

test("a product without a route is posted without the link line", async () => {
  const coal = await f.catalog.coal();
  const review = await addReview(coal);
  await sendReviewMessage(strapi, review, coal);

  const lines = callsOf("sendMessage")[0].params.text.split("\n");
  assert.deepEqual(lines.slice(0, 3), ["⭐ Новий відгук: 4 з 5", `Товар: ${coal.name}`, "Покупець: Іван Петренко"]);
});

test("without a configured bot nothing is sent", async () => {
  strapi.config.set("order-telegram", { ...CONFIG, botToken: "" });
  const coal = await f.catalog.coal();
  const review = await addReview(coal);
  await sendReviewMessage(strapi, review, coal);

  assert.deepEqual(client.calls, []);
  assert.equal((await reviewRow(review)).groupMessageId, null);
});

test("a failed send keeps the review and is logged", async () => {
  const coal = await f.catalog.coal();
  const review = await addReview(coal);
  client.fail("sendMessage", new Error("Telegram answered HTTP 500 for bottest-token"));
  const errors = captureErrorLogs(strapi);
  try {
    await sendReviewMessage(strapi, review, coal);
  } finally {
    errors.restore();
  }

  const stored = await reviewRow(review);
  assert.ok(stored);
  assert.equal(stored.groupMessageId, null);
  assert.equal(stored.messageText, null);
  assert.equal(errors.logged.length, 1);
  const logged = String(errors.logged[0][0]);
  assert.match(logged, new RegExp(`Review ${review.id}`));
  assert.doesNotMatch(logged, /test-token/);
});

test("an admin hides a review by replying 🙈", async () => {
  const product = await routedProduct();
  await addReview(product, { phone: "380960001386", rating: 5 });
  const stored = await postedReview(product, { rating: 2 });
  assert.deepEqual(await ratingOf(product), { count: 2, average: 3.5 });

  const update = answer(stored, "🙈 спам");
  assert.equal(await handle(update), "changed");

  const hidden = await reviewRow(stored);
  assert.equal(hidden.hidden, true);
  assert.equal(hidden.hiddenBy, "Олег");
  assert.equal(new Date(hidden.hiddenAt).toISOString(), NOW.toISOString());
  assert.deepEqual(await ratingOf(product), { count: 1, average: 5 });
  assertThumbsUp(update);
  assert.deepEqual(
    callsOf("editMessageText").map((call) => call.params),
    [
      {
        chat_id: GROUP_ID,
        message_id: Number(stored.groupMessageId),
        text: `${stored.messageText}\n\n🙈 Приховано: Олег, ${NOW_IN_KYIV}`,
        link_preview_options: { is_disabled: true },
      },
    ]
  );
  assert.deepEqual(callsOf("sendMessage"), []);
});

test("👁 with or without the variation selector brings it back", async () => {
  const product = await routedProduct();
  await addReview(product, { phone: "380960001386", rating: 5 });
  const stored = await postedReview(product, { rating: 2 });

  for (const [eye, options] of [
    ["👁", {}],
    ["👁️", { thread: true }],
    ["👁️ повертаємо", { thread: true, reply: false }],
  ]) {
    assert.equal(await handle(answer(stored, "🙈")), "changed");
    assert.deepEqual(await ratingOf(product), { count: 1, average: 5 });
    client.calls.length = 0;

    const update = answer(stored, eye, options);
    assert.equal(await handle(update), "changed", eye);
    const shown = await reviewRow(stored);
    assert.equal(shown.hidden, false, eye);
    assert.equal(shown.hiddenBy, null);
    assert.equal(shown.hiddenAt, null);
    assert.deepEqual(await ratingOf(product), { count: 2, average: 3.5 });
    assertThumbsUp(update);
    assert.deepEqual(
      callsOf("editMessageText").map((call) => call.params.text),
      [`${stored.messageText}\n\n👁 Повернуто: Олег, ${NOW_IN_KYIV}`]
    );
  }
});

test("a member who is not an admin changes nothing", async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);
  const update = answer(stored, "🙈", { from: MEMBER });

  assert.equal(await handle(update), "denied");
  assert.deepEqual(
    callsOf("sendMessage").map((call) => call.params),
    [{ chat_id: GROUP_ID, text: REPLIES.reviewNotAdmin, reply_parameters: { message_id: update.message.message_id } }]
  );
  assert.deepEqual(callsOf("editMessageText"), []);
  assert.equal((await reviewRow(stored)).hidden, false);
  assert.deepEqual(await ratingOf(coal), { count: 1, average: 4 });
});

test("the same update delivered twice changes the review once", async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);
  const update = answer(stored, "🙈");

  const outcomes = await Promise.all([handle(update), handle(update)]);
  assert.deepEqual(outcomes, ["changed", "same"]);
  assert.equal(await handle(update), "same");
  assert.equal(callsOf("editMessageText").length, 1);
  assert.equal((await reviewRow(stored)).hidden, true);
});

test("an ordinary reply to the review message is left alone", async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);

  assert.equal(await handle(answer(stored, "Дякую, передам постачальнику")), "note");
  assert.deepEqual(client.calls, []);
  assert.equal((await reviewRow(stored)).hidden, false);
});

test("an edited message is not a command", async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);

  assert.equal(await handle(answer(stored, "🙈", { edited: true })), "ignored");
  assert.deepEqual(client.calls, []);
  assert.equal((await reviewRow(stored)).hidden, false);
});

test("a reply from another bot is ignored", async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);
  const bot = { id: 601, is_bot: true, first_name: "Other bot" };

  assert.equal(await handle(answer(stored, "🙈", { from: bot })), "ignored");
  assert.deepEqual(client.calls, []);
  assert.equal((await reviewRow(stored)).hidden, false);
});

test("a failed change answers that the review was not changed", async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);
  const update = answer(stored, "🙈");
  const query = strapi.db.query;
  strapi.db.query = function (uid) {
    const repository = query.call(this, uid);
    if (uid !== REVIEW_UID) return repository;
    return {
      ...repository,
      updateMany: async () => {
        throw new Error("database is down");
      },
    };
  };
  const errors = captureErrorLogs(strapi);
  let outcome;
  try {
    outcome = await handle(update);
  } finally {
    errors.restore();
    strapi.db.query = query;
  }

  assert.equal(outcome, "failed");
  assert.deepEqual(
    callsOf("sendMessage").map((call) => call.params),
    [{ chat_id: GROUP_ID, text: REPLIES.reviewFailed, reply_parameters: { message_id: update.message.message_id } }]
  );
  assert.deepEqual(callsOf("setMessageReaction"), []);
  assert.deepEqual(callsOf("editMessageText"), []);
  assert.match(String(errors.logged[0]?.[0]), /database is down/);
  assert.equal((await reviewRow(stored)).hidden, false);
});
