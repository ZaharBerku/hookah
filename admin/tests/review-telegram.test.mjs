import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { loadNativeFormTransforms } from "./support/admin-form.mjs";
import { SKIP_REASON, adminClient, dialect, startStrapi } from "./support/strapi.mjs";
import { afterCommit, refusingCommits } from "./support/supplier-runs.mjs";

const require = createRequire(import.meta.url);
const { REVIEW_UID } = require("../src/reviews/content-types.js");
const { recalculateProductRating } = require("../src/reviews/rating.js");
const { handleReviewCommand, parseReviewCommand, sendReviewMessage } = require("../src/reviews/telegram.js");
const { ADMIN_PANEL } = require("../src/order-telegram/texts.js");
const { isTransient } = require("../src/telegram/client.js");
const { MAX_COMMAND_AGE_MS, createCommandPoller } = require("../src/supplier-watch/commands.js");
const { SUPPLIER_WATCH_SETTINGS_UID } = require("../src/supplier-watch/content-types.js");
const { createTelegramClient } = require("../src/supplier-watch/telegram.js");
const { readCatalogState } = require("../src/storefront/catalog-state.js");
const { storefrontNotifierIdle } = require("../src/storefront/refresh.js");
const { LEASE_MS } = require("../src/telegram/command-store.js");
const { BOT_CURSOR_UID } = require("../src/telegram/content-types.js");
const { transformDocument, handleInvisibleAttributes } = loadNativeFormTransforms();

const TOKEN = "777000:review-bot-token";
const CHAT = -1001000000003;
const TOPIC = 31;
const SHOP = "https://shop.example.test";
const NOW = new Date("2026-12-18T13:30:00Z");
const NOW_IN_KYIV = "18.12.2026 15:30";
const PHONE = "380960001385";
const QUOTED = `Петренко Іван, +380 96 000 13 85 ${PHONE}: Смак тримає довго, bot${TOKEN}`;
const SECRETS = [TOKEN, PHONE, "000 13 85", "Петренко", "Іван", "Смак тримає"];
const NOT_HANDLED = "Supplier watch commands: a command was not handled:";
const ADMIN = { id: 501, is_bot: false, first_name: "Олег" };
const MEMBER = { id: 502, is_bot: false, first_name: "Ірина" };
const FOOTER = "Приховати: 🙈 у відповідь на це повідомлення. Повернути: 👁";
const NOT_ADMIN = "Приховувати відгуки можуть лише адміністратори групи.";
const FAILED = "Відгук не змінено: помилка на сервері, деталі в логах.";
const POLLER_METHODS = new Set(["getMe", "setMyCommands", "getUpdates"]);
const TELEGRAM_API = "https://api.telegram.org";
const REVIEW_PATH = `/content-manager/collection-types/${REVIEW_UID}`;

const { fetch: originalFetch } = globalThis;

let app;
let strapi;
let admin;
let telegram;
let f;
let bot;
let poller;
let settingsId;
let brand;
let serial = 0;
let nextId = 5000;
let lastMessageId = 700000;

const newId = () => (nextId += 1);

const createBot = (statuses = { [ADMIN.id]: "administrator", [MEMBER.id]: "member" }) => {
  const calls = [];
  const batches = [];
  const failures = new Map();
  const ok = (result) => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) });
  const fetchImpl = async (url, init) => {
    const method = url.split("/").at(-1);
    const call = { method, url, body: JSON.parse(init.body) };
    calls.push(call);
    if (failures.has(method)) {
      const { description, status, parameters } = failures.get(method);
      return { ok: false, status, json: async () => ({ ok: false, description, parameters }) };
    }
    if (method === "getMe") return ok({ id: 99, is_bot: true, username: "HookahWatchBot" });
    if (method === "getUpdates") return ok(batches.shift() ?? []);
    if (method === "getChatMember") return ok({ status: statuses[call.body.user_id] ?? "left", user: { id: call.body.user_id } });
    if (method === "sendMessage") {
      call.result = { message_id: (lastMessageId += 1) };
      return ok(call.result);
    }
    return ok(true);
  };
  return {
    calls,
    statuses,
    fetchImpl,
    client: createTelegramClient({ token: TOKEN, fetchImpl }),
    queue: (...updates) => batches.push(updates),
    fail: (method, description, { status = 500, parameters } = {}) => failures.set(method, { description, status, parameters }),
    of: (method) => calls.filter((call) => call.method === method),
    own: () => calls.filter((call) => !POLLER_METHODS.has(call.method)),
  };
};

const captureLogs = () => {
  const logged = [];
  const originals = {};
  for (const level of ["info", "warn", "error"]) {
    originals[level] = strapi.log[level];
    strapi.log[level] = (...args) => logged.push([level, args.map(String).join(" ")]);
  }
  return {
    logged,
    about: (review) => logged.filter(([, text]) => text.includes(`Review ${review.id} `)),
    problems: () => logged.filter(([level, text]) => level !== "info" && !text.startsWith("Storefront refresh ")),
    restore: () => Object.assign(strapi.log, originals),
  };
};

const assertNoSecrets = ({ logged }) =>
  assert.deepEqual(logged.filter(([, text]) => SECRETS.some((secret) => text.includes(secret))), []);

const setSettings = (data) => strapi.db.query(SUPPLIER_WATCH_SETTINGS_UID).update({ where: { id: settingsId }, data });

before(async () => {
  app = await startStrapi({ name: "review_telegram", listen: true });
  strapi = app.strapi;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith(`${app.url}/`)) return originalFetch(url, init);
    if (String(url).startsWith(`${TELEGRAM_API}/`)) return telegram(url, init);
    throw new Error("only the local server and the fake Telegram are allowed");
  };
  admin = await adminClient(strapi, app.url);
  f = createOrderFixtures(strapi);
  const settings = await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({ data: { telegramChatId: String(CHAT) } });
  settingsId = settings.id;
});
after(async () => {
  await app?.stop();
  globalThis.fetch = originalFetch;
});

beforeEach(async () => {
  strapi.config.set("supplier-watch.telegramBotToken", TOKEN);
  strapi.config.set("storefront.revalidateUrl", `${SHOP}/api/revalidate`);
  strapi.config.set("storefront.revalidateSecret", "");
  await setSettings({ telegramChatId: String(CHAT), reviewsThreadId: TOPIC });
  bot = createBot();
  telegram = bot.fetchImpl;
  poller = createCommandPoller({ strapi, client: bot.client, token: TOKEN, now: () => NOW });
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

const post = (review, product) => sendReviewMessage(strapi, review, product, { fetchImpl: bot.fetchImpl });

const postedReview = async (product, overrides) => {
  const review = await addReview(product, overrides);
  await post(review, product);
  const stored = await reviewRow(review);
  bot.calls.length = 0;
  return stored;
};

const answer = (stored, text, { from = ADMIN, chat = CHAT, date, replyTo = Number(stored.groupMessageId), senderChat } = {}) => ({
  update_id: newId(),
  message: {
    message_id: newId(),
    ...(from && { from }),
    ...(senderChat && { sender_chat: senderChat }),
    chat: { id: chat, type: "supergroup", is_forum: true },
    message_thread_id: TOPIC,
    is_topic_message: true,
    date: Math.floor((date ?? new Date(NOW.getTime() - 60_000)).getTime() / 1000),
    ...(replyTo != null && { reply_to_message: { message_id: replyTo } }),
    text,
  },
});

const send = async (...updates) => {
  bot.queue(...updates);
  await poller.poll();
  await strapi.db.settleTransactionHooks();
};

const publicationOf = async (action) => {
  await strapi.db.settleTransactionHooks();
  await storefrontNotifierIdle(strapi);
  const before = await readCatalogState(strapi);
  await action();
  await strapi.db.settleTransactionHooks();
  await storefrontNotifierIdle(strapi);
  return { before, after: await readCatalogState(strapi) };
};

const assertProductPublished = ({ before, after }, product) => {
  assert.ok(after.revision > before.revision, "a publication was recorded");
  assert.deepEqual(after.all, before.all, "no full refresh");
  for (const key of [`c:${product.compositeId}`, `n:${product.odId}`]) {
    assert.ok(after.scopes[key]?.[0] > before.revision, key);
  }
};

const assertThumbsUp = (update) => {
  assert.deepEqual(
    bot.of("setMessageReaction").map((call) => call.body),
    [{ chat_id: CHAT, message_id: update.message.message_id, reaction: [{ type: "emoji", emoji: "👍" }] }]
  );
};

const assertEdited = (stored, line) => {
  assert.deepEqual(
    bot.of("editMessageText").map((call) => call.body),
    [
      {
        chat_id: String(CHAT),
        message_id: Number(stored.groupMessageId),
        text: `${stored.messageText}\n\n${line}`,
        link_preview_options: { is_disabled: true },
      },
    ]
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

test("a new review is posted to the reviews topic by the supplier watch bot", async () => {
  const product = await routedProduct();
  const review = await addReview(product);
  await post(review, product);

  const sent = bot.of("sendMessage");
  assert.equal(sent.length, 1);
  assert.equal(bot.calls.length, 1);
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
  assert.deepEqual(sent[0].body, {
    chat_id: String(CHAT),
    message_thread_id: TOPIC,
    text,
    link_preview_options: { is_disabled: true },
  });
  const stored = await reviewRow(review);
  assert.equal(Number(stored.groupMessageId), sent[0].result.message_id);
  assert.equal(stored.groupChatId, String(CHAT));
  assert.equal(stored.messageText, text);
});

test("without a bound topic the review goes to the general topic", async () => {
  await setSettings({ reviewsThreadId: null });
  const coal = await f.catalog.coal();
  const review = await addReview(coal);
  await post(review, coal);

  const [sent] = bot.of("sendMessage");
  assert.equal(sent.body.chat_id, String(CHAT));
  assert.equal(Object.hasOwn(sent.body, "message_thread_id"), false);
  assert.equal(Number((await reviewRow(review)).groupMessageId), sent.result.message_id);
});

test("a review without text says so", async () => {
  strapi.config.set("storefront.revalidateUrl", "");
  const coal = await f.catalog.coal();
  const review = await addReview(coal, { text: null, rating: 2, firstName: "Ольга", lastName: "Коваль" });
  await post(review, coal);

  assert.equal(
    bot.of("sendMessage")[0].body.text,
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
  await post(review, coal);

  const lines = bot.of("sendMessage")[0].body.text.split("\n");
  assert.deepEqual(lines.slice(0, 3), ["⭐ Новий відгук: 4 з 5", `Товар: ${coal.name}`, "Покупець: Іван Петренко"]);
});

test("without a bot token or a chat nothing is sent and the review stays", async () => {
  for (const [label, prepare] of [
    ["no token", () => strapi.config.set("supplier-watch.telegramBotToken", "")],
    ["no chat", () => setSettings({ telegramChatId: null })],
  ]) {
    await prepare();
    const coal = await f.catalog.coal();
    const review = await addReview(coal);
    const logs = captureLogs();
    try {
      await post(review, coal);
    } finally {
      logs.restore();
    }

    assert.deepEqual(bot.calls, [], label);
    const stored = await reviewRow(review);
    assert.ok(stored, label);
    assert.equal(stored.groupMessageId, null, label);
    assert.deepEqual(logs.about(review).map(([level]) => level), ["info"], label);
    strapi.config.set("supplier-watch.telegramBotToken", TOKEN);
    await setSettings({ telegramChatId: String(CHAT) });
  }
});

test("a failed send keeps the review and the log never quotes the answer of Telegram", async () => {
  const coal = await f.catalog.coal();
  const review = await addReview(coal);
  bot.fail("sendMessage", `Bad Request: ${QUOTED}`);
  const logs = captureLogs();
  try {
    await post(review, coal);
  } finally {
    logs.restore();
  }
  const stored = await reviewRow(review);
  assert.ok(stored);
  assert.equal(stored.groupMessageId, null);
  assert.equal(stored.groupChatId, null);
  assert.equal(stored.messageText, null);
  assert.deepEqual(logs.about(review), [["error", `Review ${review.id} was not posted to Telegram: Telegram answered HTTP 500`]]);
  assertNoSecrets(logs);
});

test("a posted review whose link is not saved says so, and one failed save is retried", async () => {
  const failReviewUpdates = (times) => {
    const query = strapi.db.query;
    let left = times;
    strapi.db.query = function (uid) {
      const repository = query.call(this, uid);
      if (uid !== REVIEW_UID) return repository;
      return {
        ...repository,
        update: async (params) => {
          if (left === 0) return repository.update(params);
          left -= 1;
          throw new Error(`update "reviews" set "message_text" = '${QUOTED}'`);
        },
      };
    };
    return () => (strapi.db.query = query);
  };

  const coal = await f.catalog.coal();
  const lost = await addReview(coal);
  let restore = failReviewUpdates(2);
  const logs = captureLogs();
  try {
    await post(lost, coal);
  } finally {
    logs.restore();
    restore();
  }
  const sent = bot.of("sendMessage");
  assert.equal(sent.length, 1);
  const unlinked = await reviewRow(lost);
  assert.equal(unlinked.groupMessageId, null);
  assert.equal(unlinked.messageText, null);
  const lines = logs.about(lost);
  assert.deepEqual(lines.map(([level]) => level), ["error"]);
  assert.match(lines[0][1], new RegExp(`posted to Telegram as message ${sent[0].result.message_id}\\b`));
  assert.match(lines[0][1], /admin panel/);
  assert.doesNotMatch(lines[0][1], /was not posted/);
  assertNoSecrets(logs);

  bot.calls.length = 0;
  const linked = await addReview(coal, { phone: "380960001386" });
  restore = failReviewUpdates(1);
  const second = captureLogs();
  try {
    await post(linked, coal);
  } finally {
    second.restore();
    restore();
  }
  const [retried] = bot.of("sendMessage");
  assert.equal(bot.of("sendMessage").length, 1);
  const stored = await reviewRow(linked);
  assert.equal(Number(stored.groupMessageId), retried.result.message_id);
  assert.equal(stored.groupChatId, String(CHAT));
  assert.equal(stored.messageText, retried.body.text);
  assert.deepEqual(second.logged, []);
});

test("an admin hides a review by replying 🙈 in the forum group", async () => {
  const product = await routedProduct();
  await addReview(product, { phone: "380960001386", rating: 5 });
  const stored = await postedReview(product, { rating: 2 });
  assert.deepEqual(await ratingOf(product), { count: 2, average: 3.5 });

  const update = answer(stored, "🙈 спам");
  await send(update);

  const hidden = await reviewRow(stored);
  assert.equal(hidden.hidden, true);
  assert.equal(hidden.hiddenBy, "Олег");
  assert.equal(new Date(hidden.hiddenAt).toISOString(), NOW.toISOString());
  assert.deepEqual(await ratingOf(product), { count: 1, average: 5 });
  assertThumbsUp(update);
  assertEdited(stored, `🙈 Приховано: Олег, ${NOW_IN_KYIV}`);
  assert.deepEqual(bot.of("sendMessage"), []);
});

test("an anonymous admin hides a review under the anonymous admin name", async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);

  await send(answer(stored, "🙈", { from: { id: 1087968824, is_bot: true, first_name: "Group" }, senderChat: { id: CHAT, type: "supergroup" } }));

  const hidden = await reviewRow(stored);
  assert.equal(hidden.hidden, true);
  assert.equal(hidden.hiddenBy, "анонімний адмін");
  assert.deepEqual(bot.of("getChatMember"), []);
});

test("an admin restores a review by replying 👁", async () => {
  const product = await routedProduct();
  await addReview(product, { phone: "380960001386", rating: 5 });
  const stored = await postedReview(product, { rating: 2 });

  for (const eye of ["👁", "👁️ повертаємо"]) {
    await send(answer(stored, "🙈"));
    assert.deepEqual(await ratingOf(product), { count: 1, average: 5 });
    bot.calls.length = 0;

    const update = answer(stored, eye);
    await send(update);
    const shown = await reviewRow(stored);
    assert.equal(shown.hidden, false, eye);
    assert.equal(shown.hiddenBy, null);
    assert.equal(shown.hiddenAt, null);
    assert.deepEqual(await ratingOf(product), { count: 2, average: 3.5 });
    assertThumbsUp(update);
    assertEdited(stored, `👁 Повернуто: Олег, ${NOW_IN_KYIV}`);
  }
});

const restartedPoller = () => {
  poller.stop();
  bot = createBot();
  poller = createCommandPoller({ strapi, client: bot.client, token: TOKEN, now: () => NOW });
};

test("a demotion prevents restoring a hidden review and its rating, including after replay", async () => {
  const product = await routedProduct();
  const stored = await postedReview(product);
  const hide = answer(stored, "🙈");
  await send(hide);
  const hidden = await reviewRow(stored);
  assert.equal(hidden.hidden, true);
  assert.deepEqual(await ratingOf(product), { count: 0, average: null });

  bot.statuses[ADMIN.id] = "member";
  const show = answer(stored, "👁");
  await send(show, answer(stored, "👁"));
  assert.deepEqual(await reviewRow(stored), hidden);
  assert.deepEqual(await ratingOf(product), { count: 0, average: null });
  assert.equal(bot.of("getChatMember").length, 2);
  assert.deepEqual(bot.of("sendMessage").map(({ body }) => body.text), [NOT_ADMIN]);
  assertThumbsUp(hide);
  assert.equal(bot.of("editMessageText").length, 1);

  restartedPoller();
  await send(hide, show);
  assert.deepEqual(bot.own(), []);
  assert.deepEqual(await reviewRow(stored), hidden);
  assert.deepEqual(await ratingOf(product), { count: 0, average: null });
});

test("🙈 and 👁 left unfinished by a stop are carried out in order after the restart", async () => {
  const product = await routedProduct();
  const stored = await postedReview(product);
  const other = await postedReview(await routedProduct());
  const { fetchImpl } = bot;
  const stopping = createCommandPoller({
    strapi,
    token: TOKEN,
    now: () => NOW,
    client: createTelegramClient({
      token: TOKEN,
      fetchImpl: async (url, init) => {
        if (url.endsWith("/setMessageReaction")) stopping.stop();
        return fetchImpl(url, init);
      },
    }),
  });
  const updates = [answer(other, "🙈"), answer(stored, "🙈"), answer(stored, "👁"), answer(stored, "🙈 спам")];
  bot.queue(...updates);
  await stopping.poll();
  assert.equal((await reviewRow(other)).hidden, true);
  assert.equal((await reviewRow(stored)).hidden, false);

  restartedPoller();
  await poller.poll();
  await poller.poll();
  await strapi.db.settleTransactionHooks();
  assert.deepEqual(
    bot.of("editMessageText").map(({ body }) => body.text.split("\n").at(-1).split(":")[0]),
    ["🙈 Приховано", "👁 Повернуто", "🙈 Приховано"]
  );
  assert.deepEqual(bot.of("setMessageReaction").map(({ body }) => body.message_id), updates.slice(1).map(({ message }) => message.message_id));
  assert.equal((await reviewRow(stored)).hidden, true);
  assert.deepEqual(await ratingOf(product), { count: 0, average: null });
});

test("a 🙈 delivered again after the review was restored does not hide it a second time", async () => {
  const stored = await postedReview(await routedProduct());
  const hide = answer(stored, "🙈");
  await send(hide, answer(stored, "👁"));
  assert.equal((await reviewRow(stored)).hidden, false);

  await strapi.db.query(BOT_CURSOR_UID).deleteMany({ where: {} });
  restartedPoller();
  await send(hide);
  assert.equal((await reviewRow(stored)).hidden, false);
  assert.deepEqual(bot.own(), []);
});

test("a member who is not an admin cannot hide a review", async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);
  const update = answer(stored, "🙈", { from: MEMBER });

  await send(update, answer(stored, "🙈", { from: MEMBER }));

  assert.deepEqual(
    bot.of("sendMessage").map((call) => call.body),
    [
      {
        chat_id: CHAT,
        message_thread_id: TOPIC,
        text: NOT_ADMIN,
        reply_parameters: { message_id: update.message.message_id, allow_sending_without_reply: true },
        link_preview_options: { is_disabled: true },
      },
    ],
    "the refusal is sent once"
  );
  assert.deepEqual(bot.of("editMessageText"), []);
  assert.deepEqual(bot.of("setMessageReaction"), []);
  assert.equal((await reviewRow(stored)).hidden, false);
  assert.deepEqual(await ratingOf(coal), { count: 1, average: 4 });
});

test("🙈 in reply to another message is ignored", async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);

  await send(
    answer(stored, "🙈", { replyTo: newId() }),
    answer(stored, "🙈", { replyTo: null }),
    answer(stored, "Дякую, передам постачальнику")
  );

  assert.deepEqual(bot.own(), []);
  assert.equal((await reviewRow(stored)).hidden, false);
});

test("🙈 from another chat is ignored", async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);

  await send(answer(stored, "🙈", { chat: -1001000000999 }));

  assert.deepEqual(bot.own(), []);
  assert.equal((await reviewRow(stored)).hidden, false);
});

test("🙈 to a message with the id of a review posted to another chat is ignored", async () => {
  const coal = await f.catalog.coal();
  await setSettings({ telegramChatId: "-1001000000999" });
  const elsewhere = await postedReview(coal);
  await setSettings({ telegramChatId: String(CHAT) });
  assert.equal(elsewhere.groupChatId, "-1001000000999");
  const unbound = await addReview(coal, {
    phone: "380960001386",
    groupMessageId: (lastMessageId += 1),
    messageText: "⭐ Новий відгук: 4 з 5",
  });

  await send(answer(elsewhere, "🙈"), answer(unbound, "🙈"));

  assert.deepEqual(bot.own(), []);
  assert.equal((await reviewRow(elsewhere)).hidden, false);
  assert.equal((await reviewRow(unbound)).hidden, false);
});

test("🙈 typed in the reviews topic without a reply is ignored", async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);
  const typed = answer(stored, "🙈", { replyTo: null });
  typed.message.reply_to_message = { message_id: TOPIC, forum_topic_created: {} };

  await send(typed);

  assert.equal(typed.message.message_thread_id, TOPIC);
  assert.deepEqual(bot.own(), []);
  assert.equal((await reviewRow(stored)).hidden, false);
});

test("a 🙈 older than ten minutes is ignored", async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);

  await send(answer(stored, "🙈", { date: new Date(NOW.getTime() - MAX_COMMAND_AGE_MS - 1000) }));

  assert.deepEqual(bot.own(), []);
  assert.equal((await reviewRow(stored)).hidden, false);
});

const failingReviewWrites = async (times, act) => {
  const query = strapi.db.query;
  let left = times;
  strapi.db.query = function (uid) {
    const repository = query.call(this, uid);
    if (uid !== REVIEW_UID || left === 0) return repository;
    return {
      ...repository,
      updateMany: async () => {
        left -= 1;
        throw Object.assign(new Error(`update "reviews" set "visibility_note" = '${QUOTED}' - deadlock detected`), { code: "40P01" });
      },
    };
  };
  try {
    await act();
  } finally {
    strapi.db.query = query;
  }
};

test("a change the database refused once is made on the next poll", async () => {
  const stored = await postedReview(await f.catalog.coal());
  const update = answer(stored, "🙈");
  await failingReviewWrites(1, async () => {
    await send(update);
    assert.equal((await reviewRow(stored)).hidden, false);
    assert.deepEqual(bot.of("setMessageReaction"), []);
    await poller.poll();
  });
  assert.equal((await reviewRow(stored)).hidden, true);
  assertThumbsUp(update);
  assertEdited(stored, `🙈 Приховано: Олег, ${NOW_IN_KYIV}`);
  assert.deepEqual(bot.of("sendMessage"), []);
});

/** What the group sees: a request to Telegram takes effect only when its `hold` is over. */
const createGroup = () => {
  const shown = new Map();
  return {
    lineOf: (stored) => shown.get(Number(stored.groupMessageId))?.split("\n").at(-1),
    member({ hold = async () => {}, statuses } = {}) {
      const own = createBot(statuses);
      let clock = NOW;
      const fetchImpl = async (url, init) => {
        const method = url.split("/").at(-1);
        const body = JSON.parse(init.body);
        await hold(method, body);
        const response = await own.fetchImpl(url, init);
        if (method === "editMessageText" && response.ok) shown.set(body.message_id, body.text);
        return response;
      };
      const client = createTelegramClient({ token: TOKEN, fetchImpl });
      const member = createCommandPoller({ strapi, client, token: TOKEN, now: () => clock });
      return { ...own, fetchImpl, poll: member.poll, pass: (ms) => (clock = new Date(clock.getTime() + ms)) };
    },
  };
};

const heldOnce = (method) => {
  let release;
  let reached;
  let used = false;
  const gate = new Promise((resolve) => (release = resolve));
  const waiting = new Promise((resolve) => (reached = resolve));
  const hold = async (called) => {
    if (called !== method || used) return;
    used = true;
    reached();
    await gate;
  };
  return { hold, release, waiting };
};

test("a group change during the role lookup retires moderation without hiding the review", { timeout: 10_000 }, async () => {
  const product = await routedProduct();
  const stored = await postedReview(product);
  const hide = answer(stored, "🙈");
  const group = createGroup();
  const held = heldOnce("getChatMember");
  const old = group.member({ hold: held.hold });
  old.queue(hide);
  const polling = old.poll();
  await held.waiting;
  await setSettings({ telegramChatId: "-1001000000004" });
  held.release();
  await polling;
  assert.equal((await reviewRow(stored)).hidden, false);
  assert.deepEqual(await ratingOf(product), { count: 1, average: 4 });
  assert.deepEqual(old.own().map(({ method }) => method), ["getChatMember"]);

  await setSettings({ telegramChatId: String(CHAT) });
  const next = group.member();
  next.queue(hide);
  await next.poll();
  assert.deepEqual(next.own(), []);
  assert.equal((await reviewRow(stored)).hidden, false);
});

for (const [label, method] of [
  ["edit", "editMessageText"],
  ["reaction", "setMessageReaction"],
]) {
  test(`a slow ${label} of one process does not leave the message behind the decision made in another`, async () => {
    const stored = await postedReview(await f.catalog.coal());
    const group = createGroup();
    const held = heldOnce(method);
    const slow = group.member({ hold: held.hold });
    slow.queue(answer(stored, "🙈"), answer(stored, "👁"));
    const polling = slow.poll();
    await held.waiting;
    assert.equal((await reviewRow(stored)).hidden, true);

    const next = group.member();
    next.pass(LEASE_MS + 1000);
    await next.poll();
    assert.equal((await reviewRow(stored)).hidden, false);
    assert.match(group.lineOf(stored), /^👁 Повернуто: Олег/);

    held.release();
    await polling;
    assert.match(group.lineOf(stored), /^👁 Повернуто: Олег/);
    assert.equal((await reviewRow(stored)).hidden, false);
  });
}

test("a decision saved before a stop is shown by the next process without asking for the rights again", async () => {
  const product = await routedProduct();
  await addReview(product, { phone: "380960001386", rating: 5 });
  const stored = await postedReview(product, { rating: 2 });
  const group = createGroup();
  const held = heldOnce("setMessageReaction");
  const stopped = group.member({ hold: held.hold });
  const update = answer(stored, "🙈");
  stopped.queue(update);
  const polling = stopped.poll();
  await held.waiting;
  assert.equal(group.lineOf(stored), undefined);

  const next = group.member({ statuses: { [ADMIN.id]: "left" } });
  next.pass(LEASE_MS + 1000);
  await next.poll();
  assert.deepEqual(next.of("getChatMember"), []);
  assert.deepEqual(next.of("setMessageReaction").map(({ body }) => body.message_id), [update.message.message_id]);
  assert.equal(group.lineOf(stored), `🙈 Приховано: Олег, ${NOW_IN_KYIV}`, "the time of the decision, not of the restart");
  assert.deepEqual(await ratingOf(product), { count: 1, average: 5 });
  held.release();
  await polling;
});

test("a committed moderation decision updates the rating without reacting in a group removed since", async () => {
  const product = await routedProduct();
  const stored = await postedReview(product);
  const hide = answer(stored, "🙈");
  await afterCommit(strapi, async () => (await reviewRow(stored)).hidden,
    () => setSettings({ telegramChatId: "-1001000000004" }), () => send(hide));
  assert.equal((await reviewRow(stored)).hidden, true);
  assert.deepEqual(await ratingOf(product), { count: 0, average: null });
  assert.deepEqual(bot.own().map(({ method }) => method), ["getChatMember"]);
  restartedPoller();
  await send(hide);
  assert.deepEqual(bot.own(), []);
});

test("a decision made in the admin panel during an edit is the one the message shows", async () => {
  const stored = await postedReview(await f.catalog.coal());
  const group = createGroup();
  const held = heldOnce("editMessageText");
  const member = group.member({ hold: held.hold });
  member.queue(answer(stored, "🙈"));
  const polling = member.poll();
  await held.waiting;
  await strapi.documents(REVIEW_UID).update({ documentId: stored.documentId, data: { hidden: false } });
  held.release();
  await polling;
  assert.equal((await reviewRow(stored)).hidden, false);
  assert.ok(group.lineOf(stored).startsWith(`👁 Повернуто: ${ADMIN_PANEL}, `), group.lineOf(stored));
});

test("an edit Telegram could not take is repeated, and the change itself is not", async () => {
  const stored = await postedReview(await f.catalog.coal());
  const group = createGroup();
  let refusals = 1;
  const member = group.member({
    hold: async (method) => {
      if (method === "editMessageText" && refusals-- > 0) throw new Error("socket hang up");
    },
  });
  member.queue(answer(stored, "🙈"));
  await member.poll();
  assert.equal(group.lineOf(stored), undefined);
  const { hiddenAt } = await reviewRow(stored);

  member.pass(60_000);
  await member.poll();
  assert.equal(group.lineOf(stored), `🙈 Приховано: Олег, ${NOW_IN_KYIV}`);
  assert.deepEqual((await reviewRow(stored)).hiddenAt, hiddenAt);
  await member.poll();
  assert.equal(member.of("editMessageText").length, 1);
});

test("a change that keeps failing answers with the failure text on the last attempt", async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);
  const update = answer(stored, "🙈");
  const logs = captureLogs();
  try {
    await failingReviewWrites(Infinity, async () => {
      await send(update);
      await poller.poll();
      assert.deepEqual(bot.of("sendMessage"), []);
      await poller.poll();
      await poller.poll();
    });
  } finally {
    logs.restore();
  }

  assert.deepEqual(
    bot.of("sendMessage").map((call) => [call.body.text, call.body.reply_parameters.message_id]),
    [[FAILED, update.message.message_id]]
  );
  assert.deepEqual(bot.of("setMessageReaction"), []);
  assert.deepEqual(bot.of("editMessageText"), []);
  assert.deepEqual(logs.problems(), [
    ...Array(2).fill(["warn", `${NOT_HANDLED} server error (40P01)`]),
    ["error", `Review ${stored.id} was not changed by message ${update.message.message_id}: server error (40P01)`],
  ]);
  assert.equal((await reviewRow(stored)).hidden, false);
});

for (const [method, status, linesOf] of [
  ["getChatMember", 502, () => Array(3).fill(`${NOT_HANDLED} Telegram answered HTTP 502`)],
  ["getChatMember", 403, () => [`${NOT_HANDLED} Telegram answered HTTP 403`]],
  ["editMessageText", 502, () => Array(3).fill(`${NOT_HANDLED} Telegram answered HTTP 502`)],
  ["editMessageText", 400, ({ id }) => [`Review ${id} message was not edited in Telegram: Telegram answered HTTP 400`]],
  ["setMessageReaction", 502, (_, { message }) => [`Review command ${message.message_id} got no reaction in Telegram: Telegram answered HTTP 502`]],
]) {
  test(`the log does not quote the answer when ${method} fails with ${status} for a review command`, async () => {
    const stored = await postedReview(await f.catalog.coal());
    const update = answer(stored, "🙈");
    bot.fail(method, `Bad answer: ${QUOTED}`, { status });
    const logs = captureLogs();
    try {
      await send(update);
      for (let poll = 0; poll < 3; poll += 1) await poller.poll();
    } finally {
      logs.restore();
    }
    assert.deepEqual(logs.problems(), linesOf(stored, update).map((line) => ["warn", line]));
    assertNoSecrets(logs);
  });
}

test("a failed review command keeps what the poller needs to try it again", async () => {
  const stored = await postedReview(await f.catalog.coal());
  bot.fail("editMessageText", `Too Many Requests: ${QUOTED}`, { status: 429, parameters: { retry_after: 7 } });
  const { message } = answer(stored, "🙈");
  await assert.rejects(handleReviewCommand(strapi, message, { client: bot.client, isAdmin: async () => true }), (error) => {
    assert.equal(error.message, "Telegram answered HTTP 429, retry after 7 s");
    assert.equal(error.status, 429);
    assert.equal(error.retryAfter, 7);
    assert.equal(isTransient(error), true);
    assert.ok(!SECRETS.some((secret) => String(error.stack).includes(secret)));
    return true;
  });
});

const REFUSED_INSERT = {
  postgres: {
    code: "P0001",
    create: [
      "create function refuse_command() returns trigger language plpgsql as $$ begin raise exception 'refused %', new.message; end $$",
      "create trigger refuse_command before insert on bot_commands for each row execute function refuse_command()",
    ],
    drop: ["drop trigger refuse_command on bot_commands", "drop function refuse_command()"],
  },
  sqlite: {
    code: "SQLITE_CONSTRAINT_TRIGGER",
    create: ["create trigger refuse_command before insert on bot_commands begin select raise(abort, 'refused'); end"],
    drop: ["drop trigger refuse_command"],
  },
}[dialect];

test("the log does not quote review commands the database could not save", async () => {
  const stored = await postedReview(await f.catalog.coal());
  const run = async (statements) => {
    for (const statement of statements) await strapi.db.connection.raw(statement);
  };
  await run(REFUSED_INSERT.create);
  const logs = captureLogs();
  try {
    await send(answer(stored, `🙈 ${QUOTED}`));
  } finally {
    logs.restore();
    await run(REFUSED_INSERT.drop);
  }
  assertNoSecrets(logs);
  assert.deepEqual(logs.problems(), [
    [
      "warn",
      `Supplier watch commands: polling failed: the received updates were not saved and will be read again: server error (${REFUSED_INSERT.code})`,
    ],
  ]);
});

test("hiding and showing a review republishes the pages of its product", async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);

  const hide = await publicationOf(() => send(answer(stored, "🙈")));
  assert.equal((await reviewRow(stored)).hidden, true);
  assertProductPublished(hide, coal);

  const show = await publicationOf(() => send(answer(stored, "👁")));
  assert.equal((await reviewRow(stored)).hidden, false);
  assertProductPublished(show, coal);
});

test("repeating a command repairs a rating that was not recalculated", async () => {
  const coal = await f.catalog.coal();
  await addReview(coal, { phone: "380960001386", rating: 5 });
  const stored = await postedReview(coal, { rating: 1 });
  await send(answer(stored, "🙈"));
  assert.deepEqual(await ratingOf(coal), { count: 1, average: 5 });

  await f.products().where("od_id", coal.odId).update({ rating_count: 2, rating_average: 3 });
  bot.calls.length = 0;
  const update = answer(stored, "🙈");
  const repeated = await publicationOf(() => send(update));

  assert.deepEqual(await ratingOf(coal), { count: 1, average: 5 });
  assertProductPublished(repeated, coal);
  assertThumbsUp(update);
  assert.deepEqual(bot.of("editMessageText"), [], "an unchanged review keeps its message");
});

test("a review of a product without rows does not refresh the whole storefront", async () => {
  const gone = { odId: 999_999_000 + Math.floor(Math.random() * 900), compositeId: "gone" };
  const groupMessageId = (lastMessageId += 1);
  const stored = await addReview(gone, { groupMessageId, groupChatId: String(CHAT), messageText: "⭐ Новий відгук: 4 з 5" });

  const hide = await publicationOf(() => send(answer({ ...stored, groupMessageId }, "🙈")));

  assert.equal((await reviewRow(stored)).hidden, true);
  assert.equal(hide.after.revision, hide.before.revision);
  assert.deepEqual(hide.after.all, hide.before.all);
});

const settled = () => strapi.db.settleTransactionHooks();

const saveHidden = (stored, hidden) =>
  strapi.documents(REVIEW_UID).update({ documentId: stored.documentId, data: { hidden } });

/** Resolves with what the edit view sends for the review it shows now, given the edits made to it. */
const openForm = async ({ documentId }) => {
  const { status, body } = await admin("GET", `${REVIEW_PATH}/${documentId}`);
  assert.equal(status, 200);
  const schema = strapi.contentType(REVIEW_UID);
  const initialValues = transformDocument(schema)(body.data);
  return (edits) => handleInvisibleAttributes({ ...initialValues, ...edits }, { schema, initialValues, components: {} }).data;
};

const saveForm = async ({ documentId }, form) => {
  const { status, body } = await admin("PUT", `${REVIEW_PATH}/${documentId}`, form);
  assert.equal(status, 200, JSON.stringify(body));
};

/** A review whose message already shows an earlier decision, so any further edit would be sent. */
const decidedReview = async (product) => {
  const stored = await postedReview(product);
  await send(answer(stored, "🙈"), answer(stored, "👁"));
  bot.calls.length = 0;
  return stored;
};

for (const [label, commands, hidden, note, rating] of [
  ["restored in the admin panel after 🙈", ["🙈"], false, /^👁 Повернуто: адмінка, [\d.]{10} [\d:]{5}$/, { count: 2, average: 3.5 }],
  ["hidden in the admin panel after 👁", ["🙈", "👁"], true, /^🙈 Приховано: адмінка, [\d.]{10} [\d:]{5}$/, { count: 1, average: 5 }],
]) {
  test(`a review ${label} says so in its message`, async () => {
    const product = await routedProduct();
    await addReview(product, { phone: "380960001386", rating: 5 });
    const stored = await postedReview(product, { rating: 2 });
    await send(...commands.map((command) => answer(stored, command)));
    bot.calls.length = 0;

    const form = await openForm(stored);
    await saveForm(stored, form({ hidden }));
    await settled();

    const { visibilityNote } = await reviewRow(stored);
    assert.match(visibilityNote, note);
    assertEdited(stored, visibilityNote);
    assert.deepEqual(bot.calls.map(({ url }) => url), [`${TELEGRAM_API}/bot${TOKEN}/editMessageText`], "one edit and nothing else");
    assert.deepEqual(await ratingOf(product), rating);
  });
}

test("a form opened before a newer decision changes neither its author nor its message", async () => {
  const stored = await postedReview(await f.catalog.coal());
  const form = await openForm(stored);
  await send(answer(stored, "🙈"));
  const decided = await reviewRow(stored);
  bot.calls.length = 0;

  await saveForm(stored, form({ hidden: true }));
  await settled();
  const kept = await reviewRow(stored);
  for (const field of ["hidden", "hiddenBy", "hiddenAt", "visibilityNote"]) assert.deepEqual(kept[field], decided[field], field);
  assert.deepEqual(bot.calls, []);

  const old = { groupChatId: "-1001000000999", groupMessageId: "1", messageText: "old", visibilityNote: "old", hiddenBy: "old" };
  await saveForm(stored, form({ ...old, hidden: false }));
  await settled();
  const { visibilityNote } = await reviewRow(stored);
  assert.match(visibilityNote, /^👁 Повернуто: адмінка, /);
  assertEdited(stored, visibilityNote);
});

const reviewDocuments = () => strapi.documents(REVIEW_UID);
const NEVER_POSTED = { groupMessageId: null, groupChatId: null, messageText: null };

for (const [label, prepare, act = (stored) => saveHidden(stored, true), expected = true] of [
  ["without a bot token", () => strapi.config.set("supplier-watch.telegramBotToken", "")],
  ["without a chat", () => setSettings({ telegramChatId: null })],
  ["after the group was changed", () => setSettings({ telegramChatId: "-1001000000999" })],
  ["that was never posted", ({ id }) => strapi.db.query(REVIEW_UID).update({ where: { id }, data: NEVER_POSTED })],
  ["saved with the value it has", () => {}, (stored) => saveHidden(stored, false), false],
  ["saved without a decision", () => {}, ({ documentId }) => reviewDocuments().update({ documentId, data: { rating: 1 } }), false],
  ["deleted in the admin panel", () => {}, ({ documentId }) => reviewDocuments().delete({ documentId }), null],
]) {
  test(`nothing is sent to Telegram for a review ${label}`, async () => {
    const coal = await f.catalog.coal();
    const stored = await decidedReview(coal);
    await prepare(stored);
    const logs = captureLogs();
    try {
      await act(stored);
      await settled();
    } finally {
      logs.restore();
    }
    assert.deepEqual(bot.calls, []);
    assert.equal((await reviewRow(stored))?.hidden ?? null, expected);
    assert.deepEqual(await ratingOf(coal), expected === false ? { count: 1, average: 4 } : { count: 0, average: null });
    assert.deepEqual(logs.about(stored), []);
    assert.deepEqual(logs.logged.filter(([level]) => level === "error"), []);
  });
}

test("the message changes only after the COMMIT of the outermost transaction", { skip: SKIP_REASON }, async () => {
  const stored = await decidedReview(await f.catalog.coal());
  const hide = () => saveHidden(stored, true);
  const hideAndFail = async () => {
    await hide();
    throw new Error("stopped");
  };
  await assert.rejects(strapi.db.transaction(hideAndFail), /stopped/);
  await strapi.db.transaction(() => assert.rejects(strapi.db.savepoint(hideAndFail), /stopped/));
  await refusingCommits(strapi, { table: "reviews", when: "new.hidden" }, async () => {
    await hide();
    await strapi.db.transaction(hide);
    await strapi.db.transaction(() => strapi.db.savepoint(hide));
    await settled();
  });
  assert.equal((await reviewRow(stored)).hidden, false);
  assert.deepEqual(bot.calls, []);

  await strapi.db.transaction(async () => {
    await strapi.db.savepoint(hide);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(bot.calls, []);
  });
  await settled();
  assertEdited(stored, (await reviewRow(stored)).visibilityNote);
});

test("a save in the admin panel does not wait for Telegram", { timeout: 10_000 }, async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);
  const held = heldOnce("editMessageText");
  telegram = createGroup().member({ hold: held.hold }).fetchImpl;
  await saveForm(stored, (await openForm(stored))({ hidden: true }));
  await held.waiting;
  assert.equal((await reviewRow(stored)).hidden, true);
  held.release();
  await settled();
  assert.deepEqual(await ratingOf(coal), { count: 0, average: null });
});

for (const [label, status, attempts, warning] of [
  ["refuses", 400, 1, "was not edited in Telegram"],
  ["cannot take", 502, 3, "may show an older decision"],
]) {
  test(`an edit Telegram ${label} leaves the saved decision and the rating as they are`, async () => {
    const coal = await f.catalog.coal();
    const stored = await postedReview(coal);
    let edits = 0;
    telegram = async () => {
      edits += 1;
      return { ok: false, status, json: async () => ({ ok: false, description: `Bad answer: ${QUOTED}` }) };
    };
    const logs = captureLogs();
    try {
      await saveForm(stored, (await openForm(stored))({ hidden: true }));
      await settled();
    } finally {
      logs.restore();
    }
    assert.equal(edits, attempts);
    assert.equal((await reviewRow(stored)).hidden, true);
    assert.deepEqual(await ratingOf(coal), { count: 0, average: null });
    assert.deepEqual(logs.about(stored), [["warn", `Review ${stored.id} message ${warning}: Telegram answered HTTP ${status}`]]);
    assertNoSecrets(logs);
  });
}

test("an edit is not repeated when Telegram asks for a longer wait than the limit", async () => {
  const stored = await postedReview(await f.catalog.coal());
  let edits = 0;
  telegram = async () => {
    edits += 1;
    return { ok: false, status: 429, json: async () => ({ ok: false, description: "Too Many Requests", parameters: { retry_after: 3600 } }) };
  };
  const logs = captureLogs();
  try {
    await saveHidden(stored, true);
    await settled();
  } finally {
    logs.restore();
  }
  assert.equal(edits, 1);
  assert.deepEqual(logs.about(stored), [
    ["warn", `Review ${stored.id} message may show an older decision: Telegram answered HTTP 429, retry after 3600 s`],
  ]);
});

test("a repeated edit shows the decision made since, and none goes to a group changed since", async () => {
  const group = createGroup();
  const moderator = group.member();
  const failOnce = (then) => {
    let failed = false;
    return group.member({
      hold: async (method) => {
        if (method !== "editMessageText" || failed) return;
        failed = true;
        await then();
        throw new Error("socket hang up");
      },
    });
  };

  const stored = await postedReview(await f.catalog.coal());
  telegram = failOnce(async () => {
    moderator.queue(answer(stored, "👁"));
    await moderator.poll();
  }).fetchImpl;
  await saveHidden(stored, true);
  await settled();
  assert.equal((await reviewRow(stored)).hidden, false);
  assert.equal(group.lineOf(stored), `👁 Повернуто: Олег, ${NOW_IN_KYIV}`);

  const moved = await postedReview(await f.catalog.coal());
  const last = failOnce(() => setSettings({ telegramChatId: "-1001000000999" }));
  telegram = last.fetchImpl;
  await saveHidden(moved, true);
  await settled();
  assert.equal((await reviewRow(moved)).hidden, true);
  assert.deepEqual(last.calls, []);
});

test("a slow edit from the admin panel does not leave the message behind a newer decision in the group", { timeout: 10_000 }, async () => {
  const stored = await postedReview(await f.catalog.coal());
  const group = createGroup();
  const held = heldOnce("editMessageText");
  telegram = group.member({ hold: held.hold }).fetchImpl;
  await saveHidden(stored, true);
  await held.waiting;

  const moderator = group.member();
  moderator.queue(answer(stored, "👁"));
  await moderator.poll();
  assert.match(group.lineOf(stored), /^👁 Повернуто: Олег/);

  held.release();
  await settled();
  assert.equal((await reviewRow(stored)).hidden, false);
  assert.equal(group.lineOf(stored), `👁 Повернуто: Олег, ${NOW_IN_KYIV}`);
});

const MAX_EDITS = 5;
const KEEPS_CHANGING = "the decision changed during each of 5 edits";

/** Holds the first `times` edits of a process until `decide` saved a newer decision and its own process showed it. */
const overtakenBy = (times, decide) => {
  let edits = 0;
  return async (method) => {
    if (method !== "editMessageText" || edits === times) return;
    edits += 1;
    await decide(edits);
  };
};

const NOT_MODIFIED = { ok: false, status: 400, json: async () => ({ ok: false, description: "Bad Request: message is not modified" }) };

for (const [label, times, edits, { answered = (response) => response, warnings = [] } = {}] of [
  ["four decisions made during its edits needs no edit after the fifth", MAX_EDITS - 1, MAX_EDITS],
  ["five decisions made during its edits shows the last one", MAX_EDITS, MAX_EDITS + 1],
  ["five decisions made during edits that changed nothing shows the last one", MAX_EDITS, MAX_EDITS + 1, { answered: () => NOT_MODIFIED }],
  ["decisions that never stop gives up with a warning", Infinity, 3 * MAX_EDITS, { warnings: [KEEPS_CHANGING] }],
]) {
  test(`a message behind ${label}`, { timeout: 20_000 }, async () => {
    const stored = await postedReview(await f.catalog.coal());
    const group = createGroup();
    const moderator = group.member();
    const decide = async (edit) => {
      moderator.queue(answer(stored, edit % 2 === 1 ? "👁" : "🙈"));
      await moderator.poll();
    };
    const panel = group.member({ hold: overtakenBy(times, decide) });
    const sent = () => panel.of("editMessageText").length;
    telegram = async (url, init) => {
      const response = await panel.fetchImpl(url, init);
      return sent() <= MAX_EDITS ? answered(response) : response;
    };
    const logs = captureLogs();
    try {
      await saveHidden(stored, true);
      await settled();
    } finally {
      logs.restore();
    }
    assert.equal(sent(), edits);
    assert.deepEqual(
      logs.problems(),
      warnings.map((reason) => ["warn", `Review ${stored.id} message may show an older decision: ${reason}`])
    );
    if (warnings.length === 0) assert.equal(group.lineOf(stored), (await reviewRow(stored)).visibilityNote);
  });
}

for (const [label, telegramChatId] of [
  ["changed", "-1001000000999"],
  ["removed", null],
]) {
  test(`a decision made during the last edit is not sent to a group ${label} since`, async () => {
    const stored = await postedReview(await f.catalog.coal());
    const group = createGroup();
    const moderator = group.member();
    const decide = async (edit) => {
      moderator.queue(answer(stored, edit % 2 === 1 ? "👁" : "🙈"));
      await moderator.poll();
      if (edit === MAX_EDITS) await setSettings({ telegramChatId });
    };
    const panel = group.member({ hold: overtakenBy(Infinity, decide) });
    telegram = panel.fetchImpl;
    const logs = captureLogs();
    try {
      await saveHidden(stored, true);
      await settled();
    } finally {
      logs.restore();
    }
    assert.equal(panel.calls.length, MAX_EDITS);
    assert.deepEqual(logs.problems(), []);
  });
}

for (const [label, times, edits, failures, movedTo] of [
  ["the last edit of a command is shown on the next poll", MAX_EDITS, MAX_EDITS + 1, 1],
  ["every edit of a command ends the attempts with a warning", Infinity, 3 * MAX_EDITS, 3],
  ["the last edit of a command is not sent to a group changed since", Infinity, MAX_EDITS, 0, "-1001000000999"],
]) {
  test(`a decision made in the admin panel during ${label}`, { timeout: 20_000 }, async () => {
    const stored = await postedReview(await f.catalog.coal());
    const group = createGroup();
    telegram = group.member().fetchImpl;
    const decide = async (edit) => {
      await saveHidden(stored, edit % 2 === 0);
      await settled();
      if (movedTo && edit === MAX_EDITS) await setSettings({ telegramChatId: movedTo });
    };
    const member = group.member({ hold: overtakenBy(times, decide) });
    member.queue(answer(stored, "🙈"));
    const logs = captureLogs();
    try {
      for (let poll = 0; poll < 4; poll += 1) await member.poll();
    } finally {
      logs.restore();
    }
    assert.equal(member.of("editMessageText").length, edits);
    assert.deepEqual(logs.problems(), Array(failures).fill(["warn", `${NOT_HANDLED} ${KEEPS_CHANGING}`]));
    const { hidden, visibilityNote } = await reviewRow(stored);
    if (times === MAX_EDITS) {
      assert.equal(hidden, false, "the command is not carried out a second time");
      assert.equal(group.lineOf(stored), visibilityNote);
    }
  });
}

test("a save that meets an unfinished decision of another process is recorded after it", { skip: SKIP_REASON }, async () => {
  const coal = await f.catalog.coal();
  const stored = await postedReview(coal);
  const lockWaiters = async () => {
    const { rows } = await strapi.db.connection.raw(
      "select count(*)::int as waiting from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()"
    );
    return rows[0].waiting;
  };
  let saving;
  await strapi.db.connection.transaction(async (trx) => {
    await trx("reviews").where({ id: stored.id }).update({ hidden: true, hidden_by: "Олег", hidden_at: NOW, visibility_note: "🙈 Приховано: Олег" });
    saving = saveHidden(stored, false);
    const deadline = Date.now() + 5000;
    while ((await lockWaiters()) === 0) {
      assert.ok(Date.now() < deadline, "the save waits for the other process");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  });
  await saving;
  await settled();

  const shown = await reviewRow(stored);
  assert.equal(shown.hidden, false);
  assert.equal(shown.hiddenBy, null);
  assert.equal(shown.hiddenAt, null);
  assert.match(shown.visibilityNote, /^👁 Повернуто: адмінка, /);
  assertEdited(stored, shown.visibilityNote);
  assert.deepEqual(await ratingOf(coal), { count: 1, average: 4 });
});
