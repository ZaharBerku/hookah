import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { CANCELLED, CONFIRMED, DONE, ORDER_UID, PROCESSING, SHIPPED, captureErrorLogs, createOrderFixtures } from "./order-fixtures.mjs";
import { SRC, load } from "./support/storefront-modules.mjs";
import { startStrapi } from "./support/strapi.mjs";
import { fakeClient } from "./support/telegram-client.mjs";

const require = createRequire(import.meta.url);
const { ORDER_POST_UID } = require("../src/order-telegram/content-types");
const { findPostByThread, linesMatchPost, registerOrderPosts } = require("../src/order-telegram/posts");
const { readPostedOrder } = require("../src/order-telegram/post-reads");
const { keycap } = require("../src/order-telegram/post-display");
const { EMOJI_BY_STATUS } = require("../src/order-telegram/texts");
const { MAX_COMPOSITE_ID_LENGTH, MAX_ITEM_QUANTITY, MAX_ORDER_ITEMS } = require("../src/api/order/utils/order-stock");

// The storefront's own code runs against this Strapi over HTTP. Only Telegram is replaced.
const storefront = (path) => load(join(SRC, `lib/${path}.ts`));
const { deliverOrder, deliveryDeps } = storefront("orderDelivery");
const { buildStoredOrderPosts, sweepUnnotifiedOrders } = storefront("orderNotifier");
const { repostOrders } = storefront("repostOrders");
const { strapiGraphql } = storefront("strapi");
const { GET_ORDER_BY_DOCUMENT_ID_QUERY } = load(join(SRC, "query/order.ts"));

const CHANNEL = -1001000000001;
const GROUP = -1001000000002;
const SECRET = "webhook-secret";
const automaticCopy = JSON.parse(readFileSync(new URL("./fixtures/order-telegram/automatic-copy.json", import.meta.url)));

let app, strapi, f, longItems, telegram, cms, errors, logged;
const realFetch = globalThis.fetch;
const realError = console.error;
let messageId = 5000;

const refused = () => Response.json({ ok: false, description: "Too Many Requests" }, { status: 429 });
const broken = (code) => Object.assign(new TypeError("fetch failed"), { cause: { code } });
const partOf = (text) => /\((\d+)\/\d+\)/.exec(text)?.[1] ?? "1";

const telegramFetch = (init) => {
  const { text } = JSON.parse(init.body);
  const behaviour = telegram.plan.shift() ?? "ok";
  if (behaviour === "refused") return refused();
  if (behaviour === "offline") throw broken("ECONNREFUSED");
  if (behaviour === "vanished") throw broken("ECONNRESET");
  const message = { id: (messageId += 1), text };
  telegram.messages.push(message);
  if (behaviour === "lost") throw broken("ECONNRESET");
  return Response.json({ ok: true, result: { message_id: message.id } });
};

const token = async (permissions) =>
  (await strapi.service("admin::api-token-content-api").create({
    name: `storefront-${randomUUID()}`, description: "", type: "custom", lifespan: null, permissions,
  })).accessKey;

before(async () => {
  app = await startStrapi({ name: "order_delivery", listen: true });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
  process.env.STRAPI_URL = app.url;
  process.env.ORDER_TELEGRAM_BOT_TOKEN = "123456:test";
  process.env.ORDER_TELEGRAM_CHANNEL_ID = String(CHANNEL);
  process.env.API_TOKEN = await token([
    "api::order.order.find", "api::order.order.create",
    "api::order.order.claimNotification", "api::order.order.markNotified",
  ]);
  strapi.orderTelegramClient = fakeClient();
  strapi.config.set("order-telegram", {
    botToken: "123456:test", webhookSecret: SECRET, channelId: String(CHANNEL), groupId: String(GROUP), publicUrl: app.url,
  });
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.telegram.org/")) return telegramFetch(init);
    const action = /\/(claim-notification|mark-notified)$/.exec(String(url))?.[1];
    if (action) cms.actions.push(action);
    const kind = action && (JSON.parse(init.body).delivery.outcome ? "receipt" : "claim");
    if (cms.hold[kind]?.shift()) {
      cms.held.push(() => realFetch(url, { ...init, signal: undefined }).then((response) => response.json()));
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }
    const response = await realFetch(url, init);
    if (cms.lose[kind]?.shift()) {
      await response.text();
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }
    return response;
  };
  const products = [];
  for (let index = 0; index < 14; index += 1) {
    products.push(await f.createProduct({ name: `Item ${index + 1} ${"ж".repeat(230)}`, stock: 1000 }));
  }
  longItems = products.map(({ compositeId }) => ({ compositeId, quantity: 1 }));
});
after(async () => {
  globalThis.fetch = realFetch;
  console.error = realError;
  await app?.stop();
});
beforeEach(async (t) => {
  telegram = { messages: [], plan: [] };
  cms = { lose: {}, hold: {}, held: [], actions: [] };
  logged = [];
  console.error = (...values) => logged.push(values.map((value) => value?.message ?? String(value)).join(" "));
  errors = captureErrorLogs(strapi);
  t.after?.(errors.restore);
  await f.orders().whereNull("notified_at").update({ notified_at: new Date(), notify_delivery: null });
});

const createOrder = (items) =>
  f.createOrder(items, {
    lastName: "Buyer", phoneNumber: "+380000000000", address: "City", department: "Branch 1", idempotencyKey: `key-${randomUUID()}`,
  });
const longOrder = () => createOrder(longItems);
const shortOrder = async (count = 2) => {
  const lines = [];
  for (let index = 0; index < count; index += 1) lines.push({ compositeId: (await f.catalog.coal(6)).compositeId, quantity: 2 });
  return createOrder(lines);
};

const read = (order) => strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
const render = async (order) => {
  const stored = await read(order);
  return buildStoredOrderPosts(stored, order.id);
};
const deps = (overrides = {}) => ({ ...deliveryDeps(2000, Date.now() + 60_000), ...overrides });
const deliver = async (order, options = {}, overrides) => {
  const stored = await read(order);
  return deliverOrder(String(order.id), { render: () => buildStoredOrderPosts(stored, order.id), ...options }, deps(overrides));
};
const sweep = (limits = { limit: 10, candidates: 20 }) =>
  sweepUnnotifiedOrders({
    graphql: (query, variables) => strapiGraphql(query, variables), delivery: deps(), canSweep: () => true,
  }, limits);
const repost = (order, resolve) =>
  repostOrders([order.documentId], {
    loadOrder: async (documentId) =>
      (await strapiGraphql(GET_ORDER_BY_DOCUMENT_ID_QUERY, { documentId })).data.orders.data[0] ?? null,
    delivery: deps(), pauseMs: 0, sleep: async () => {},
  }, resolve).then(([result]) => result);

const state = async (order) => {
  const row = await read(order);
  return {
    notified: Boolean(row.notifiedAt),
    posted: Boolean(row.postedAt),
    parts: row.notifyDelivery?.parts.map((part) => part.state) ?? null,
  };
};
const PENDING = { notified: false, posted: false };
const FINISHED = { notified: true, posted: true, parts: null };
const sentParts = () => telegram.messages.map(({ text }) => partOf(text));
const uncertain = async (sending, part) => {
  const result = await sending;
  assert.deepEqual([result.outcome, result.reason, result.part], ["failed", "UNCERTAIN", part]);
  assert.match(result.attempt, /^[a-f0-9]{24}$/);
  return result;
};
const storedPosts = (order) =>
  strapi.db.query(ORDER_POST_UID).findMany({ where: { order: { id: order.id } }, orderBy: { channelMessageId: "asc" } });

/** The first line of the channel post is brought up to date after the answer to the sender. */
const waitForHeader = async (order, header) => {
  const deadline = Date.now() + 5000;
  let text;
  do {
    [{ text }] = await storedPosts(order);
    if (text.startsWith(header)) return;
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  } while (Date.now() < deadline);
  assert.fail(`expected ${header}, got ${text.split("\n", 1)[0]}`);
};

const assertRegistered = async (order, parts, messages = telegram.messages) => {
  await strapi.db.settleTransactionHooks();
  assert.deepEqual(await state(order), FINISHED);
  const rows = await storedPosts(order);
  assert.deepEqual(rows.map((row) => Number(row.channelMessageId)), messages.map(({ id }) => id));
  assert.deepEqual(rows.map((row) => row.part), parts.map((_, index) => index + 1));
  assert.deepEqual(rows.map((row) => row.snapshot), parts.map(({ snapshot }) => snapshot));
  assert.deepEqual(messages.map(({ text }) => text), parts.map(({ text }) => text));
  assert.equal(new Set(rows.map((row) => row.deliveryId)).size, 1);
  assert.ok(rows[0].deliveryId);
  return rows;
};

/** Delivers the calls the network kept back until their sender had given up. */
const deliverHeld = async () => {
  const answers = [];
  for (const send of cms.held.splice(0)) answers.push((await send()).data.delivery);
  return answers;
};

const expireLease = async (order) => {
  const { notifyDelivery } = await read(order);
  const past = new Date(Date.now() - 10 * 60 * 1000);
  await f.orders().where("id", order.id).update({
    notify_claimed_at: past,
    ...(notifyDelivery && { notify_delivery: JSON.stringify({ ...notifyDelivery, leaseUntil: past.toISOString() }) }),
  });
};

const plain = (html) => html.replace(/<[^>]*>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&").trim();
let updateId = 200000;
const forward = async ({ id, text }) => {
  const update = structuredClone(automaticCopy);
  update.update_id = updateId += 1;
  update.message.message_id = updateId;
  update.message.text = plain(text);
  update.message.chat.id = GROUP;
  update.message.forward_origin = { ...update.message.forward_origin, chat: { id: CHANNEL, type: "channel" }, message_id: id };
  const response = await realFetch(`${app.url}/api/order-telegram/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": SECRET },
    body: JSON.stringify(update),
  });
  assert.equal(response.status, 200);
  return updateId;
};

const call = (order, action, body, apiToken = process.env.API_TOKEN) =>
  realFetch(`${app.url}/api/orders/${order.id}/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiToken}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (response) => ({ status: response.status, body: await response.json() }));
const owner = () => randomUUID();
/** An owner that says when it started, the way the storefront names its senders. */
const sender = (startedAt = Date.now()) => `${startedAt}-${randomUUID()}`;
const claimAs = async (order, claimant, extra = {}) =>
  (await call(order, "claim-notification", { delivery: { version: 1, owner: claimant, parts: await render(order), ...extra } })).body.data;
const recordAs = (order, claimant, step, outcome) =>
  call(order, "claim-notification", { delivery: { version: 1, owner: claimant, id: step.id, part: step.part, ...outcome } });

/** Makes PostgreSQL refuse the COMMIT, after every statement of the transaction has succeeded. */
const refuseCommit = async (t, table, condition = "true") => {
  const name = `refuse_${randomUUID().slice(0, 8)}`;
  await f.db.raw(`create function ${name}() returns trigger language plpgsql as $$ begin raise exception 'commit refused'; end $$`);
  await f.db.raw(`create constraint trigger ${name} after insert or update on ${table} deferrable initially deferred
    for each row when (${condition}) execute function ${name}()`);
  let active = true;
  const restore = async () => {
    if (!active) return;
    active = false;
    await f.db.raw(`drop trigger ${name} on ${table}`);
    await f.db.raw(`drop function ${name}()`);
  };
  t.after(restore);
  return restore;
};

describe("a delivery over HTTP", () => {
  for (const [name, create, count] of [["short", shortOrder, 1], ["long", longOrder, 2]]) {
    test(`a ${name} order is sent in parts and registered exactly as rendered`, async () => {
      const order = await create();
      const parts = await render(order);
      assert.equal(parts.length, count);
      assert.deepEqual(await deliver(order), { outcome: "sent" });
      await assertRegistered(order, parts);
      assert.equal(await linesMatchPost(strapi, await read(order)), true);
      assert.deepEqual(await deliver(order), { outcome: "skipped", reason: "NOTIFIED" });
      assert.equal(telegram.messages.length, count);
    });
  }

  test("a refused part 2 keeps part 1, and the rest is sent as first rendered after the order changed and closed", async () => {
    const order = await longOrder();
    const parts = await render(order);
    telegram.plan = ["ok", "refused"];
    assert.deepEqual(await deliver(order), { outcome: "failed", reason: "SEND", part: 2 });
    assert.deepEqual(await state(order), { ...PENDING, parts: ["sent", "waiting"] });
    assert.deepEqual(await storedPosts(order), []);

    const items = await f.storedItems(order);
    await f.orders().where("id", order.id).update({ order: JSON.stringify(items.map((item) => ({ ...item, quantity: 2 }))) });
    await f.updateOrder(order, { name: "Renamed" });
    await f.updateOrder(order, { orderStatus: SHIPPED });
    assert.deepEqual(await sweep(), { found: 1, sent: 1, skipped: 0, failed: 0 });
    assert.deepEqual(sentParts(), ["1", "2"]);
    await assertRegistered(order, parts);
    await waitForHeader(order, `${EMOJI_BY_STATUS[SHIPPED]} ${SHIPPED}`);
  });

  test("a delivery that has not reached the channel is rendered again from the corrected order", async () => {
    const order = await shortOrder();
    telegram.plan = ["refused"];
    assert.deepEqual(await deliver(order), { outcome: "failed", reason: "SEND", part: 1 });
    await f.updateOrder(order, { name: "Corrected" });
    assert.deepEqual(await deliver(order), { outcome: "sent" });
    assert.match(telegram.messages[0].text, /Corrected/);
    await assertRegistered(order, await render(order));
  });

  test("a closed order that never reached the channel is not announced and leaves the sweep", async () => {
    const order = await shortOrder();
    telegram.plan = ["offline"];
    assert.equal((await deliver(order)).reason, "SEND");
    await f.updateOrder(order, { orderStatus: CANCELLED });
    assert.deepEqual(await sweep(), { found: 1, sent: 0, skipped: 1, failed: 0 });
    assert.deepEqual(telegram.messages, []);
    assert.deepEqual(await sweep(), { found: 0, sent: 0, skipped: 0, failed: 0 });
    assert.deepEqual(await state(order), { ...PENDING, parts: [] });
  });

  test("answers lost after the commit repeat neither a message nor a registration", async () => {
    for (const lose of [
      { claim: [true] },
      { receipt: [true] },
      { receipt: [false, true] },
    ]) {
      telegram.messages = [];
      cms.lose = lose;
      const order = await longOrder();
      assert.deepEqual(await deliver(order), { outcome: "sent" }, JSON.stringify(lose));
      assert.deepEqual(sentParts(), ["1", "2"]);
      await assertRegistered(order, await render(order));
    }
  });

  test("a registration whose every answer was lost is recognised by the next sender", async () => {
    const order = await shortOrder();
    cms.lose = { receipt: [true, true, true] };
    const { attempt, ...result } = await deliver(order);
    assert.deepEqual(result, { outcome: "failed", reason: "MARK", part: 1, messageIds: [telegram.messages[0].id] });
    assert.match(attempt, /^[a-f0-9]{24}$/);
    assert.deepEqual(await state(order), FINISHED);
    assert.deepEqual(await deliver(order), { outcome: "skipped", reason: "NOTIFIED" });
    assert.equal(telegram.messages.length, 1);
  });

  for (const [lost, reason] of [[2, "INCOMPLETE"], [3, "MARK"]]) {
    test(`part 2 handed out in ${lost} lost answers is given back and sent once by the next sender`, async () => {
      const order = await longOrder();
      cms.lose = { receipt: Array(lost).fill(true) };
      assert.equal((await deliver(order)).reason, reason);
      assert.deepEqual(sentParts(), ["1"]);
      assert.deepEqual(await state(order), { ...PENDING, parts: ["sent", "waiting"] });
      assert.deepEqual(await sweep(), { found: 1, sent: 1, skipped: 0, failed: 0 });
      assert.deepEqual(sentParts(), ["1", "2"]);
      await assertRegistered(order, await render(order));
    });
  }

  test("every call of a sender uses the action an older CMS answers without marking the order", async () => {
    cms.lose = { claim: [true, true] };
    const order = await longOrder();
    assert.equal((await deliver(order)).reason, "CLAIM");
    assert.equal((await deliver(order)).outcome, "sent");
    assert.deepEqual([...new Set(cms.actions)], ["claim-notification"]);
  });

  test("a claim whose answers were all lost frees the part it never sent", async () => {
    const order = await shortOrder();
    cms.lose = { claim: [true, true] };
    assert.deepEqual(await deliver(order), { outcome: "failed", reason: "CLAIM" });
    assert.deepEqual(await state(order), { ...PENDING, parts: [] });
    assert.deepEqual(await deliver(order), { outcome: "sent" });
    assert.equal(telegram.messages.length, 1);
  });

  test("a part is not started when its outcome could not be recorded in time", async () => {
    const order = await longOrder();
    let left = 13_000;
    const timeLeft = () => left;
    const sendPart = async (...args) => {
      left = 9000;
      return deliveryDeps(2000, 0).sendPart(...args);
    };
    assert.deepEqual(await deliver(order, {}, { timeLeft, sendPart }), { outcome: "failed", reason: "INCOMPLETE" });
    assert.deepEqual(sentParts(), ["1"]);
    assert.deepEqual(await state(order), { ...PENDING, parts: ["sent", "waiting"] });
    assert.deepEqual(await sweep(), { found: 1, sent: 1, skipped: 0, failed: 0 });
    assert.deepEqual(sentParts(), ["1", "2"]);
  });
});

describe("an unknown outcome", () => {
  test("the forward to the discussion group proves the part and the delivery finishes without a sender", async () => {
    const order = await shortOrder();
    const parts = await render(order);
    telegram.plan = ["lost"];
    const { attempt } = await uncertain(deliver(order), 1);
    assert.deepEqual(await sweep(), { found: 1, sent: 0, skipped: 0, failed: 1 });
    assert.equal((await uncertain(repost(order), 1)).attempt, attempt);
    assert.equal(telegram.messages.length, 1);
    const thread = await forward(telegram.messages[0]);
    const [row] = await assertRegistered(order, parts);
    assert.equal(Number(row.threadMessageId), thread);
  });

  test("after a forward proves part 1 the next sender sends only part 2", async () => {
    const order = await longOrder();
    telegram.plan = ["lost"];
    assert.equal((await deliver(order)).reason, "UNCERTAIN");
    await forward(telegram.messages[0]);
    assert.deepEqual(await state(order), { ...PENDING, parts: ["sent", "waiting"] });
    assert.deepEqual(await sweep(), { found: 1, sent: 1, skipped: 0, failed: 0 });
    assert.deepEqual(sentParts(), ["1", "2"]);
    await assertRegistered(order, await render(order));
  });

  test("a forward with another text, part count or order proves nothing", async () => {
    const order = await longOrder();
    const other = await shortOrder();
    telegram.plan = ["vanished"];
    assert.equal((await deliver(order)).reason, "UNCERTAIN");
    const [first] = await render(order);
    for (const text of [first.text.replace("City", "Town"), first.text.replace("(1/2)", "(1/3)"), first.text.replace(`№ ${order.id}`, `№ ${other.id}`)]) {
      await forward({ id: (messageId += 1), text });
    }
    assert.deepEqual(await state(order), { ...PENDING, parts: ["sending", "waiting"] });
  });

  test("an operator says that the part is not in the channel, then it is sent once", async () => {
    const order = await longOrder();
    telegram.plan = ["ok", "vanished"];
    await uncertain(deliver(order), 2);
    const { attempt } = await uncertain(repost(order), 2);
    assert.equal((await repost(order, { part: 1, attempt, messageId: null })).reason, "CONFLICT");
    assert.equal((await repost(order, { part: 2, attempt, messageId: null })).outcome, "sent");
    assert.deepEqual(sentParts(), ["1", "2"]);
    await assertRegistered(order, await render(order));
  });

  test("an operator names the message, and one that belongs elsewhere is refused", async () => {
    const [order, posted] = [await longOrder(), await shortOrder()];
    assert.deepEqual(await deliver(posted), { outcome: "sent" });
    const foreign = telegram.messages[0].id;
    telegram.messages = [];
    telegram.plan = ["ok", "lost"];
    const { attempt } = await uncertain(deliver(order), 2);
    for (const wrong of [foreign, telegram.messages[0].id]) {
      assert.equal((await repost(order, { part: 2, attempt, messageId: wrong })).reason, "CONFLICT");
    }
    cms.lose = { claim: [true] };
    assert.equal((await repost(order, { part: 2, attempt, messageId: telegram.messages[1].id })).outcome, "sent");
    assert.deepEqual(sentParts(), ["1", "2"]);
    await assertRegistered(order, await render(order));
  });

  for (const [name, create, part] of [["the only", shortOrder, 1], ["the last", longOrder, 2]]) {
    test(`a decision about ${name} part counts once and only for the attempt it names`, async () => {
      const order = await create();
      telegram.plan = [...Array(part - 1).fill("ok"), "lost", "lost"];
      const first = { part, attempt: (await uncertain(deliver(order), part)).attempt };
      const { attempt } = await uncertain(repost(order, { ...first, messageId: null }), part);
      assert.notEqual(attempt, first.attempt);
      const sent = telegram.messages.length;
      const [early, late] = telegram.messages.slice(-2);

      assert.equal((await uncertain(repost(order, { ...first, messageId: null }), part)).attempt, attempt);
      for (const resolve of [{ ...first, messageId: early.id }, { part, attempt: "0".repeat(24), messageId: null }]) {
        assert.equal((await repost(order, resolve)).reason, "CONFLICT");
      }
      const thread = await forward(early);
      assert.equal((await findPostByThread(strapi, thread)).orderId, null);
      assert.equal((await state(order)).parts.at(-1), "sending");
      assert.equal(telegram.messages.length, sent);

      const decision = { part, attempt, messageId: late.id };
      assert.equal((await repost(order, decision)).outcome, "sent");
      assert.equal((await repost(order, decision)).reason, "ALREADY_POSTED");
      const repeated = await claimAs(order, owner(), { repost: true, resolve: decision });
      assert.deepEqual(repeated.delivery, { state: "done", posts: part });
      const other = { delivery: { version: 1, owner: owner(), repost: true, resolve: { ...decision, messageId: early.id } } };
      assert.equal((await call(order, "claim-notification", other)).status, 409);
      assert.equal(telegram.messages.length, sent);
      assert.deepEqual((await storedPosts(order)).at(-1).channelMessageId, String(late.id));
    });
  }
});

describe("an attempt that was dismissed", () => {
  const dismissed = async () => {
    const order = await shortOrder();
    telegram.plan = ["lost"];
    const decision = { part: 1, attempt: (await uncertain(repost(order), 1)).attempt, messageId: null };
    return { order, decision, early: telegram.messages[0] };
  };
  const decide = (order, decision) =>
    call(order, "claim-notification", { delivery: { version: 1, owner: owner(), repost: true, resolve: decision } });
  const setItems = (order, items) => f.orders().where("id", order.id).update({ order: JSON.stringify(items) });

  const operations = {
    "the decision came without parts": async (order, decision) => {
      for (let round = 0; round < 2; round += 1) {
        assert.deepEqual((await decide(order, decision)).body.data.delivery, { state: "none" });
      }
    },
    "the order could not be rendered": async (order, decision) => {
      const items = await f.storedItems(order);
      await setItems(order, [{ ...items[0], price: null }]);
      assert.equal((await repost(order, decision)).reason, "DATA");
      await setItems(order, items);
    },
    "the order was closed and opened again": async (order, decision) => {
      await f.updateOrder(order, { orderStatus: CONFIRMED });
      await decide(order, decision);
      assert.equal((await sweep()).found, 0);
      await f.updateOrder(order, { orderStatus: PROCESSING });
    },
    "a sender without parts claimed the order and gave up": async (order, decision) => {
      await decide(order, decision);
      await expireLease(order);
      const claims = [await call(order, "claim-notification"), await call(order, "claim-notification")];
      assert.deepEqual(claims.map(({ body }) => body.data.claimed), [true, false]);
      assert.equal((await claimAs(order, owner())).delivery.state, "busy");
    },
    "the order was silenced": async (order, decision) => {
      await decide(order, decision);
      assert.equal((await call(order, "mark-notified")).body.data.marked, true);
    },
    "another text was refused by Telegram": async (order, decision) => {
      await decide(order, decision);
      await expireLease(order);
      const { name } = await read(order);
      await f.updateOrder(order, { name: "Corrected" });
      telegram.plan = ["refused"];
      assert.equal((await deliver(order)).reason, "SEND");
      await f.updateOrder(order, { name });
    },
  };
  for (const [name, operation] of Object.entries(operations)) {
    test(`its late forward proves nothing about the next one after ${name}`, async () => {
      const { order, decision, early } = await dismissed();
      await operation(order, decision);
      await expireLease(order);
      telegram.plan = ["lost"];
      const { attempt } = await uncertain(repost(order), 1);
      assert.equal(telegram.messages.at(-1).text, early.text);
      const thread = await forward(early);
      assert.equal((await findPostByThread(strapi, thread)).orderId, null);
      assert.equal((await state(order)).parts[0], "sending");
      assert.equal((await uncertain(repost(order, decision), 1)).attempt, attempt);
      const late = telegram.messages.at(-1).id;
      assert.equal((await repost(order, { part: 1, attempt, messageId: late })).outcome, "sent");
      assert.deepEqual((await storedPosts(order)).map((row) => Number(row.channelMessageId)), [late]);
      assert.equal(telegram.messages.length, 2);
    });
  }

  test("gets no receipt and no part for its sender any more", async () => {
    const order = await longOrder();
    const [first, second] = [owner(), owner()];
    const { delivery: step } = await claimAs(order, first);
    await expireLease(order);
    const decision = { part: 1, attempt: step.attempt, messageId: null };
    await decide(order, decision);
    assert.equal((await recordAs(order, first, step, { outcome: "sent", messageId: (messageId += 1), more: true })).status, 409);
    assert.deepEqual((await claimAs(order, first)).delivery, { state: "paused" });
    assert.deepEqual(await state(order), { ...PENDING, parts: ["waiting", "waiting"] });
    const { delivery: next } = await claimAs(order, second);
    assert.deepEqual([next.state, next.part], ["next", 1]);
    assert.deepEqual((await decide(order, decision)).body.data.delivery, { state: "busy" });
  });

  test("is remembered in a bounded list", async () => {
    const { order, decision, early } = await dismissed();
    let next = decision;
    for (let round = 0; round < 14; round += 1) {
      telegram.plan = ["vanished"];
      next = { ...decision, attempt: (await uncertain(repost(order, next), 1)).attempt };
    }
    const [{ dismissed: kept }] = (await read(order)).notifyDelivery.parts;
    assert.equal(kept.length, 10);
    assert.equal((await repost(order, decision)).reason, "CONFLICT");
    await forward(early);
    assert.equal((await state(order)).parts[0], "sending");
  });
});

describe("a message that is already confirmed", () => {
  const unfinished = async () => {
    const order = await longOrder();
    telegram.plan = ["ok", "refused"];
    assert.equal((await deliver(order)).reason, "SEND");
    return { order, id: telegram.messages.at(-1).id };
  };
  const undecided = async () => {
    const order = await longOrder();
    telegram.plan = ["vanished"];
    return { order, attempt: (await uncertain(deliver(order), 1)).attempt };
  };
  const markWith = (order, id) =>
    call(order, "mark-notified", { posts: [{ messageId: id, text: `🔄\n№ ${order.id}` }] });

  test("belongs to its unfinished order, and its discussion stays closed until the whole order is registered", async () => {
    const { order, id } = await unfinished();
    const thread = await forward(telegram.messages[0]);
    const other = await undecided();
    assert.equal((await repost(other.order, { part: 1, attempt: other.attempt, messageId: id })).reason, "CONFLICT");
    assert.deepEqual(await state(other.order), { ...PENDING, parts: ["sending", "waiting"] });
    const older = await shortOrder();
    assert.equal((await markWith(older, id)).status, 409);
    assert.deepEqual(await state(older), { ...PENDING, parts: null });
    assert.deepEqual(await storedPosts(older), []);
    assert.equal((await findPostByThread(strapi, thread)).orderId, null);

    assert.equal((await repost(order)).outcome, "sent");
    await assertRegistered(order, await render(order));
    assert.equal((await findPostByThread(strapi, thread)).orderId, order.id);
  });

  test("goes to one of two orders that claim it at once", async () => {
    for (let round = 0; round < 4; round += 1) {
      const orders = [await undecided(), await undecided()];
      const id = (messageId += 1);
      telegram.plan = ["refused", "refused"];
      const results = await Promise.all(orders.map(({ order, attempt }) => repost(order, { part: 1, attempt, messageId: id })));
      assert.deepEqual(results.map(({ reason }) => reason).sort(), ["CONFLICT", "SEND"]);
      const parts = await Promise.all(orders.map(async ({ order }) => (await state(order)).parts[0]));
      assert.deepEqual(parts, results.map(({ reason }) => (reason === "SEND" ? "sent" : "sending")));
    }
  });

  test("goes either to an unfinished delivery or to a sender without parts", async () => {
    for (let round = 0; round < 4; round += 1) {
      const [{ order, attempt }, older] = [await undecided(), await shortOrder()];
      const id = (messageId += 1);
      telegram.plan = ["refused"];
      const [result, marked] = await Promise.all([repost(order, { part: 1, attempt, messageId: id }), markWith(older, id)]);
      assert.ok((result.reason === "SEND" && marked.status === 409) || (result.reason === "CONFLICT" && marked.status === 200),
        `${result.reason} ${marked.status}`);
      assert.equal((await storedPosts(older)).length, marked.status === 200 ? 1 : 0);
    }
  });
});

describe("ownership", () => {
  test("two senders at once deliver one copy", async () => {
    const order = await longOrder();
    const results = await Promise.all([deliver(order), deliver(order, { repost: true }), sweep()]);
    assert.equal([results[0].outcome === "sent", results[1].outcome === "sent", results[2].sent === 1].filter(Boolean).length, 1);
    assert.deepEqual(sentParts(), ["1", "2"]);
    await assertRegistered(order, await render(order));
  });

  test("a late receipt counts while the part still waits for its sender, and the new owner goes on", async () => {
    const order = await longOrder();
    const [first, second] = [owner(), owner()];
    const { delivery: step } = await claimAs(order, first);
    assert.deepEqual([step.state, step.part, step.total], ["next", 1, 2]);
    assert.equal((await claimAs(order, second)).delivery.state, "busy");
    await expireLease(order);
    assert.deepEqual((await claimAs(order, second)).delivery, { state: "uncertain", part: 1, attempt: step.attempt });

    const late = await recordAs(order, first, step, { outcome: "sent", messageId: (messageId += 1) });
    assert.equal(late.status, 200);
    const next = (await claimAs(order, second)).delivery;
    assert.deepEqual([next.state, next.part], ["next", 2]);
    const repeated = await recordAs(order, first, step, { outcome: "sent", messageId, more: true });
    assert.deepEqual(repeated.body.data.delivery, { state: "busy" });
    const done = await recordAs(order, second, next, { outcome: "sent", messageId: (messageId += 1) });
    assert.deepEqual(done.body.data.delivery, { state: "done", posts: 2 });
  });

  for (const [name, create] of [["the only", shortOrder], ["the last", longOrder]]) {
    test(`a late receipt for ${name} part changes neither the newer receipt nor the edited post`, async () => {
      const order = await create();
      const [first, second] = [owner(), owner()];
      let { delivery: step } = await claimAs(order, first);
      const known = [];
      while (step.part < step.total) {
        known.push((messageId += 1));
        step = (await recordAs(order, first, step, { outcome: "sent", messageId, more: true })).body.data.delivery;
      }
      await expireLease(order);
      const again = (await claimAs(order, second, { resolve: { part: step.part, attempt: step.attempt, messageId: null } })).delivery;
      assert.deepEqual([again.state, again.part], ["next", step.part]);
      const late = { outcome: "sent", messageId: (messageId += 1) };
      const fresh = { outcome: "sent", messageId: (messageId += 1) };
      assert.equal((await recordAs(order, first, step, late)).status, 409);
      assert.equal((await recordAs(order, second, again, fresh)).status, 200);
      await f.updateOrder(order, { orderStatus: DONE });
      await strapi.db.settleTransactionHooks();
      await waitForHeader(order, `${EMOJI_BY_STATUS[DONE]} ${DONE}`);
      const edited = await storedPosts(order);
      assert.deepEqual(edited.map((row) => Number(row.channelMessageId)), [...known, fresh.messageId]);
      assert.equal((await recordAs(order, first, step, late)).status, 409);
      const repeated = await recordAs(order, second, again, fresh);
      assert.deepEqual(repeated.body.data.delivery, { state: "done", posts: step.total });
      assert.deepEqual(await storedPosts(order), edited);
    });
  }

  test("a sender that repeats a receipt gets the part it was already given", async () => {
    const order = await longOrder();
    const claimant = owner();
    const { delivery: step } = await claimAs(order, claimant);
    assert.deepEqual((await claimAs(order, claimant)).delivery, step);
    const receipt = { outcome: "sent", messageId: (messageId += 1), more: true };
    const { delivery: next } = (await recordAs(order, claimant, step, receipt)).body.data;
    assert.equal(next.part, 2);
    assert.deepEqual((await recordAs(order, claimant, step, receipt)).body.data.delivery, next);
    const other = await recordAs(order, claimant, step, { ...receipt, messageId: (messageId += 1) });
    assert.equal(other.status, 409);
    assert.equal(other.body.error.details.code, "DELIVERY_CONFLICT");
    assert.deepEqual((await recordAs(order, claimant, step, { ...receipt, more: false })).body.data.delivery, { state: "paused" });
    assert.deepEqual(await state(order), { ...PENDING, parts: ["sent", "waiting"] });
  });
});

describe("a call that arrives after its sender has given up", () => {
  const assertReleased = async (order, answers) => {
    assert.deepEqual(answers, answers.map(() => ({ state: "paused" })));
    assert.deepEqual(await state(order), { ...PENDING, parts: ["sent", "waiting"] });
    assert.deepEqual(await sweep(), { found: 1, sent: 1, skipped: 0, failed: 0 });
    assert.deepEqual(sentParts(), ["1", "2"]);
    await assertRegistered(order, await render(order));
  };

  test("a receipt that asks for more does not take back a part its sender released", async () => {
    const order = await longOrder();
    cms.hold = { receipt: [true, true] };
    assert.equal((await deliver(order)).reason, "INCOMPLETE");
    await assertReleased(order, await deliverHeld());
  });

  for (const kind of ["receipt", "claim"]) {
    test(`a ${kind} does not hand out a part Telegram has refused since`, async () => {
      const order = await longOrder();
      cms.hold = { [kind]: [true] };
      telegram.plan = ["ok", "refused"];
      assert.deepEqual(await deliver(order), { outcome: "failed", reason: "SEND", part: 2 });
      await assertReleased(order, await deliverHeld());
    });
  }

  for (const held of [1, 2]) {
    test(`${held} of 2 claims do not start the delivery their sender has cancelled`, async () => {
      const order = await shortOrder();
      cms.hold = { claim: Array(held).fill(true) };
      cms.lose = { claim: [true] };
      assert.equal((await deliver(order)).reason, "CLAIM");
      assert.deepEqual(await deliverHeld(), Array(held).fill({ state: "paused" }));
      assert.deepEqual(await state(order), { ...PENDING, parts: [] });
      assert.equal((await deliver(order)).outcome, "sent");
      assert.equal(telegram.messages.length, 1);
      await assertRegistered(order, await render(order));
    });
  }

  const cancel = (order, claimant) =>
    call(order, "claim-notification", { delivery: { version: 1, owner: claimant, outcome: "not-sent" } });
  const events = {
    "a claim without parts": async (order) => {
      assert.deepEqual((await claimAs(order, owner(), { parts: undefined })).delivery, { state: "none" });
    },
    "the order was closed and opened again": async (order) => {
      await f.updateOrder(order, { orderStatus: CONFIRMED });
      assert.equal((await deliver(order)).reason, "NOTHING");
      await f.updateOrder(order, { orderStatus: PROCESSING });
    },
    "a claim of a sender without parts": async (order) => {
      const claims = [await call(order, "claim-notification"), await call(order, "claim-notification")];
      assert.deepEqual(claims.map(({ body }) => body.data.claimed), [true, false]);
      assert.equal((await claimAs(order, owner())).delivery.state, "busy");
    },
    "the order was silenced": async (order) => {
      assert.equal((await call(order, "mark-notified")).body.data.marked, true);
    },
    "many other senders gave up": async (order) => {
      for (let round = 0; round < 12; round += 1) {
        cms.lose = { claim: [true, true] };
        assert.equal((await deliver(order)).reason, "CLAIM");
      }
      assert.equal((await read(order)).notifyDelivery.released.length, 10);
    },
  };
  for (const [name, happen] of Object.entries(events)) {
    for (const held of [1, 2]) {
      test(`${held} of 2 cancelled claims get no part after ${name}`, async () => {
        const order = await shortOrder();
        cms.hold = { claim: Array(held).fill(true) };
        cms.lose = { claim: Array(2 - held).fill(true) };
        assert.equal((await deliver(order, { repost: true })).reason, "CLAIM");
        await happen(order);
        await expireLease(order);
        assert.deepEqual(await deliverHeld(), Array(held).fill({ state: "paused" }));
        const { notifyDelivery } = await read(order);
        assert.deepEqual(notifyDelivery.parts, []);
        assert.doesNotMatch(JSON.stringify(notifyDelivery), /Buyer|City|Branch|\+380/);
        assert.equal((await deliver(order, { repost: true })).outcome, "sent");
        assert.equal(telegram.messages.length, 1);
        await assertRegistered(order, await render(order));
      });
    }
  }

  test("senders that do not say when they started wait for a while once too many have given up", async () => {
    const order = await shortOrder();
    const first = owner();
    await cancel(order, first);
    for (let round = 0; round < 10; round += 1) await cancel(order, owner());
    for (const late of [first, owner()]) assert.deepEqual((await claimAs(order, late)).delivery, { state: "paused" });
    const known = sender();
    assert.equal((await claimAs(order, known)).delivery.state, "next");
    await cancel(order, known);
    const { notifyDelivery } = await read(order);
    assert.ok(new Date(notifyDelivery.refusedUntil) - Date.now() <= 2 * 60 * 1000);
    const past = new Date(Date.now() - 1000).toISOString();
    await f.orders().where("id", order.id).update({ notify_delivery: JSON.stringify({ ...notifyDelivery, refusedUntil: past }) });
    assert.equal((await claimAs(order, owner())).delivery.state, "next");
  });

  test("a sender whose clock is far ahead does not hold back the others once it is forgotten", async () => {
    const order = await shortOrder();
    const ahead = sender(Date.now() + 24 * 60 * 60 * 1000);
    await cancel(order, ahead);
    for (let round = 0; round < 12; round += 1) await cancel(order, sender());
    assert.deepEqual((await claimAs(order, ahead)).delivery, { state: "paused" });
    assert.equal((await deliver(order)).outcome, "sent");
  });

  test("the sender at work keeps its turn while later ones give up", async () => {
    const order = await longOrder();
    const first = sender();
    const { delivery: step } = await claimAs(order, first);
    for (let round = 1; round <= 12; round += 1) await cancel(order, sender(Date.now() + round));
    assert.deepEqual((await claimAs(order, first)).delivery, step);
    const { delivery: next } = (await recordAs(order, first, step, { outcome: "sent", messageId: (messageId += 1), more: true })).body.data;
    assert.deepEqual([next.state, next.part], ["next", 2]);
  });

  test("a cancellation without a delivery neither ends the claim of a sender without parts nor touches a posted order", async () => {
    const order = await shortOrder();
    assert.equal((await call(order, "claim-notification")).body.data.claimed, true);
    const cancel = () => call(order, "claim-notification", { delivery: { version: 1, owner: owner(), outcome: "not-sent" } });
    assert.deepEqual((await cancel()).body.data.delivery, { state: "paused" });
    assert.equal((await call(order, "claim-notification")).body.data.claimed, false);
    assert.equal((await claimAs(order, owner())).delivery.state, "busy");
    await expireLease(order);
    assert.equal((await deliver(order)).outcome, "sent");
    await cancel();
    await assertRegistered(order, await render(order));
  });

  test("the part goes to the next sender while the released one keeps asking", async () => {
    const order = await longOrder();
    const [first, second] = [owner(), owner()];
    const { delivery: step } = await claimAs(order, first);
    const receipt = { outcome: "sent", messageId: (messageId += 1) };
    const ask = (more) => recordAs(order, first, step, { ...receipt, more }).then(({ body }) => body.data.delivery);
    assert.equal((await ask(true)).part, 2);
    assert.deepEqual([await ask(false), await ask(true), await ask(false)], Array(3).fill({ state: "paused" }));
    assert.deepEqual((await claimAs(order, first)).delivery, { state: "paused" });
    const { delivery: next } = await claimAs(order, second);
    assert.deepEqual([next.state, next.part], ["next", 2]);
    assert.deepEqual([await ask(true), await ask(false)], Array(2).fill({ state: "busy" }));
    assert.deepEqual((await claimAs(order, second)).delivery, next);
    const unknown = () => recordAs(order, second, next, { outcome: "unknown", more: true }).then(({ body }) => body.data.delivery);
    const expected = { state: "uncertain", part: 2, attempt: next.attempt };
    assert.deepEqual([await unknown(), await unknown()], [expected, expected]);
    const done = await recordAs(order, second, next, { outcome: "sent", messageId: (messageId += 1) });
    assert.deepEqual(done.body.data.delivery, { state: "done", posts: 2 });
  });
});

describe("a commit the database refuses", () => {
  test("a refused registration keeps the receipts and finishes after the order left processing", async (t) => {
    const order = await longOrder();
    const restore = await refuseCommit(t, "order_posts", "new.part is not null");
    const result = await deliver(order);
    assert.deepEqual([result.reason, result.part, result.messageIds], ["MARK", 2, [telegram.messages[1].id]]);
    assert.match(logged.at(-1), new RegExp(`not confirmed.*message ${telegram.messages[1].id}.*do not delete`, "i"));
    assert.doesNotMatch(logged.join("\n"), /not saved/);
    assert.deepEqual(await state(order), { ...PENDING, parts: ["sent", "sent"] });
    assert.deepEqual(await storedPosts(order), []);
    await restore();
    await f.updateOrder(order, { orderStatus: DONE });
    assert.deepEqual(await sweep(), { found: 1, sent: 1, skipped: 0, failed: 0 });
    assert.deepEqual(sentParts(), ["1", "2"]);
    await strapi.db.settleTransactionHooks();
    const rows = await storedPosts(order);
    assert.deepEqual(rows.map((row) => Number(row.channelMessageId)), telegram.messages.map(({ id }) => id));
    await waitForHeader(order, `${EMOJI_BY_STATUS[DONE]} ${DONE}`);
  });

  test("a refused receipt is not reported as saved and the message is found by its forward", async (t) => {
    const order = await longOrder();
    const restore = await refuseCommit(t, "orders", `new.id = ${order.id} and new.notify_delivery::text like '%"messageId"%'`);
    const result = await deliver(order);
    assert.deepEqual([result.reason, result.part, result.messageIds], ["MARK", 1, [telegram.messages[0].id]]);
    assert.deepEqual(sentParts(), ["1"]);
    assert.deepEqual(await state(order), { ...PENDING, parts: ["sending", "waiting"] });
    assert.ok(logged.some((line) => line.includes(`message ${telegram.messages[0].id}`)));
    await restore();
    await forward(telegram.messages[0]);
    await expireLease(order);
    assert.deepEqual(await deliver(order), { outcome: "sent" });
    assert.deepEqual(sentParts(), ["1", "2"]);
    await assertRegistered(order, await render(order));
  });

  test("a refused claim sends nothing", async (t) => {
    const order = await shortOrder();
    const restore = await refuseCommit(t, "orders", `new.id = ${order.id}`);
    assert.deepEqual(await deliver(order), { outcome: "failed", reason: "CLAIM" });
    assert.deepEqual(telegram.messages, []);
    await restore();
    assert.deepEqual(await deliver(order), { outcome: "sent" });
  });
});

describe("silenced orders, older senders and missing rights", () => {
  test("an order silenced without a post is left to a manual repost", async () => {
    const order = await longOrder();
    const silenced = await call(order, "mark-notified");
    assert.deepEqual(silenced.body, { data: { id: order.id, marked: true } });
    assert.deepEqual(await state(order), { notified: true, posted: false, parts: null });
    const { notifiedAt } = await read(order);
    assert.deepEqual(await deliver(order), { outcome: "skipped", reason: "NOTIFIED" });
    telegram.plan = ["ok", "refused"];
    assert.equal((await repost(order)).reason, "SEND");
    assert.deepEqual(await state(order), { notified: true, posted: false, parts: ["sent", "waiting"] });
    assert.equal((await repost(order)).outcome, "sent");
    assert.deepEqual(sentParts(), ["1", "2"]);
    await strapi.db.settleTransactionHooks();
    assert.deepEqual((await read(order)).notifiedAt, notifiedAt);
    assert.equal((await repost(order)).reason, "ALREADY_POSTED");
  });

  test("silencing a started delivery stops the sweep and keeps the delivered parts for a repost", async () => {
    const order = await longOrder();
    telegram.plan = ["ok", "refused"];
    await deliver(order);
    await call(order, "mark-notified");
    assert.deepEqual(await sweep(), { found: 0, sent: 0, skipped: 0, failed: 0 });
    assert.equal((await repost(order)).outcome, "sent");
    assert.deepEqual(sentParts(), ["1", "2"]);
  });

  test("the deployed sender without parts still claims and marks, but not over a started delivery", async () => {
    const order = await longOrder();
    assert.deepEqual((await call(order, "claim-notification")).body, { data: { id: order.id, claimed: true, notified: false } });
    assert.equal((await claimAs(order, owner())).delivery.state, "busy");
    const texts = (await render(order)).map(({ text }) => ({ messageId: (messageId += 1), text }));
    assert.equal((await call(order, "mark-notified", { posts: texts.slice(0, 1) })).status, 400);
    assert.deepEqual(await state(order), { ...PENDING, parts: null });
    assert.deepEqual((await call(order, "mark-notified", { posts: texts })).body, { data: { id: order.id, marked: true, posts: 2 } });
    assert.deepEqual((await call(order, "mark-notified", { posts: texts })).body, { data: { id: order.id, marked: false, posts: 2 } });

    const started = await longOrder();
    telegram.plan = ["ok", "refused"];
    await deliver(started);
    await expireLease(started);
    assert.deepEqual((await call(started, "claim-notification")).body, { data: { id: started.id, claimed: false, notified: false } });
    const copy = (await render(started)).map(({ text }) => ({ messageId: (messageId += 1), text }));
    assert.equal((await call(started, "mark-notified", { posts: copy })).status, 409);
    assert.deepEqual(await state(started), { ...PENDING, parts: ["sent", "waiting"] });
  });

  test("two copies of the deployed sender are registered apart, and a mix of them is refused", async () => {
    const order = await longOrder();
    const copy = async () => (await render(order)).map(({ text }) => ({ messageId: (messageId += 1), text }));
    const mark = (posts) => call(order, "mark-notified", { posts });
    const [first, second] = [await copy(), await copy()];
    for (const posts of [first, second]) assert.equal((await mark(posts)).status, 200);
    await strapi.db.settleTransactionHooks();
    const stored = await storedPosts(order);
    for (const old of [false, true]) {
      if (old) await f.db("order_posts").whereIn("id", stored.map(({ id }) => id)).update({ delivery_id: null });
      const before = await storedPosts(order);
      for (const mixed of [[first[0], second[1]], [second[0], first[1]]]) assert.equal((await mark(mixed)).status, 409);
      for (const posts of [first, second]) {
        assert.deepEqual((await mark(posts)).body, { data: { id: order.id, marked: false, posts: 2 } });
      }
      await strapi.db.settleTransactionHooks();
      assert.deepEqual(await storedPosts(order), before);
    }
    const ids = stored.map((row) => row.deliveryId);
    assert.ok(ids[0] && ids[2]);
    assert.notEqual(ids[0], ids[2]);
    assert.deepEqual(ids, [ids[0], ids[0], ids[2], ids[2]]);
  });

  test("two old posts without marks are not confirmed as one copy", async () => {
    const order = await shortOrder();
    const [one, two] = ["🔄\nBuyer", "Items"].map((text) => ({ messageId: (messageId += 1), text }));
    await registerOrderPosts(strapi, order.id, [one]);
    await registerOrderPosts(strapi, order.id, [two], { firstPart: 2 });
    await f.db("order_posts").whereIn("channel_message_id", [one.messageId, two.messageId]).update({ delivery_id: null });
    await f.orders().where("id", order.id).update({ posted_at: null, notified_at: null });
    const before = await storedPosts(order);
    for (const posts of [[one, two], [one]]) assert.equal((await call(order, "mark-notified", { posts })).status, 409);
    await strapi.db.settleTransactionHooks();
    assert.deepEqual(await state(order), { ...PENDING, parts: null });
    assert.deepEqual(await storedPosts(order), before);
  });

  test("a token without the claim right leaves the order recoverable and sends nothing", async (t) => {
    const order = await shortOrder();
    const full = process.env.API_TOKEN;
    t.after(() => { process.env.API_TOKEN = full; });
    process.env.API_TOKEN = await token(["api::order.order.find"]);
    assert.deepEqual(await deliver(order), { outcome: "failed", reason: "CLAIM" });
    assert.match(logged.join("\n"), /claim-notification answered 403.*"claimNotification" permission/);
    assert.doesNotMatch(logged.join("\n"), new RegExp(`${process.env.API_TOKEN}|Bearer`));
    process.env.API_TOKEN = full;
    assert.deepEqual(await sweep(), { found: 1, sent: 1, skipped: 0, failed: 0 });
  });

  test("the delivery is private, and neither a new order nor an edit can set it", async () => {
    const { attributes } = strapi.contentType(ORDER_UID);
    assert.equal(attributes.notifyDelivery.private, true);
    for (const query of [
      "{ orders { data { attributes { notifyDelivery } } } }",
      "{ orders(filters: { notifyDelivery: { notNull: true } }) { data { id } } }",
    ]) {
      const response = await realFetch(`${app.url}/graphql`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${process.env.API_TOKEN}` },
        body: JSON.stringify({ query }),
      });
      assert.match(await response.text(), /\\"notifyDelivery\\" (on type|is not defined)/, query);
    }

    const [{ compositeId }] = longItems;
    const forged = { version: 1, id: "forged", parts: [{ text: "x", state: "sent", messageId: 1 }] };
    const order = await f.createOrder([{ compositeId, quantity: 1 }], { notifyDelivery: forged, idempotencyKey: `key-${randomUUID()}` });
    assert.equal((await read(order)).notifyDelivery, null);
    telegram.plan = ["vanished"];
    await deliver(order);
    await f.updateOrder(order, { notifyDelivery: null, name: "Edited" });
    assert.deepEqual((await state(order)).parts, ["sending"]);
  });

  test("malformed delivery calls are refused without touching the order", async () => {
    const order = await shortOrder();
    const valid = { version: 1, owner: owner() };
    const parts = await render(order);
    for (const delivery of [
      null, {}, { ...valid, version: 2 }, { ...valid, owner: "short" },
      { ...valid, resolve: { part: 0, attempt: "a".repeat(24), messageId: null } }, { ...valid, resolve: { part: 1, attempt: "a".repeat(24) } },
      { ...valid, resolve: { part: 1, messageId: null } }, { ...valid, resolve: { part: 1, attempt: "A", messageId: null } },
      { ...valid, parts: [] }, { ...valid, parts: "x" }, { ...valid, parts: [null] }, { ...valid, parts: [{ text: "" }] },
      { ...valid, parts: [{ ...parts[0], snapshot: null }] },
    ]) {
      await expireLease(order);
      const { status } = await call(order, "claim-notification", { delivery });
      assert.equal(status, 400, JSON.stringify(delivery)?.slice(0, 80));
    }
    for (const delivery of [
      { ...valid, outcome: null }, { ...valid, outcome: "sent", id: "x", part: 1 }, { ...valid, outcome: "sent", id: "x", part: 1, messageId: -1 },
      { ...valid, outcome: "other", id: "x", part: 1 },
    ]) {
      assert.equal((await call(order, "claim-notification", { delivery })).status, 400, JSON.stringify(delivery));
    }
    assert.equal((await call({ id: 999999 }, "claim-notification", { delivery: valid })).body.error.details.code, "ORDER_NOT_FOUND");
    assert.deepEqual(await state(order), { ...PENDING, parts: null });
  });
});

describe("an order that changed or was posted before the claim", () => {
  const forget = (order) => f.orders().where("id", order.id).update({ notified_at: null, posted_at: null, notify_claimed_at: null });

  for (const status of [CONFIRMED, SHIPPED, DONE]) {
    test(`an order that became ${EMOJI_BY_STATUS[status]} after it was read is not announced`, async () => {
      const order = await shortOrder();
      const stored = await read(order);
      await f.updateOrder(order, { orderStatus: status });
      assert.equal((await read(order)).stockReserved, true);
      const render = () => buildStoredOrderPosts(stored, order.id);
      for (const repost of [false, true]) {
        assert.deepEqual(await deliver(order, { render, repost }), { outcome: "skipped", reason: "NOTHING" });
      }
      assert.deepEqual((await call(order, "claim-notification")).body.data, { id: order.id, claimed: false, notified: false });
      assert.deepEqual(telegram.messages, []);
      assert.deepEqual(await sweep(), { found: 0, sent: 0, skipped: 0, failed: 0 });
    });
  }

  for (const [name, withSnapshot] of [["with display data", true], ["of an older sender", false]]) {
    test(`posts ${name} are recovered in their own limits instead of a new copy`, async () => {
      const order = await longOrder();
      const parts = await render(order);
      await registerOrderPosts(strapi, order.id, parts.map(({ text, snapshot }) => ({ messageId: (messageId += 1), text, ...(withSnapshot && { snapshot }) })));
      await strapi.db.settleTransactionHooks();
      const posts = await storedPosts(order);
      const items = await f.storedItems(order);
      await f.orders().where("id", order.id).update({ order: JSON.stringify(items.slice(0, 2)) });
      for (const again of [() => repost(order), () => deliver(order), () => sweep()]) {
        await forget(order);
        const result = await again();
        assert.ok(result.outcome === "sent" || result.sent === 1, JSON.stringify(result));
        assert.deepEqual(telegram.messages, []);
        assert.deepEqual(await state(order), FINISHED);
      }
      await forget(order);
      assert.deepEqual((await call(order, "claim-notification")).body.data, { id: order.id, claimed: false, notified: true });
      assert.deepEqual(await state(order), FINISHED);
      assert.deepEqual(await storedPosts(order), posts);
    });
  }

  test("posts with a missing part are a conflict that does not hold up the other orders", async () => {
    const order = await longOrder();
    await deliver(order);
    await strapi.db.settleTransactionHooks();
    const [, second] = await storedPosts(order);
    await strapi.db.query(ORDER_POST_UID).delete({ where: { id: second.id } });
    await forget(order);
    telegram.messages = [];
    assert.equal((await repost(order)).reason, "CONFLICT");
    await expireLease(order);
    assert.equal((await deliver(order)).reason, "CONFLICT");
    await expireLease(order);
    assert.deepEqual((await call(order, "claim-notification")).body.data, { id: order.id, claimed: false, notified: false });
    assert.deepEqual(telegram.messages, []);
    assert.deepEqual(await state(order), { ...PENDING, parts: null });
    assert.notEqual((await read(order)).notifyClaimedAt, null);
    await expireLease(order);
    const waiting = await shortOrder();
    telegram.plan = ["refused"];
    await deliver(waiting);
    assert.deepEqual(await sweep({ limit: 1, candidates: 2 }), { found: 2, sent: 0, skipped: 0, failed: 1 });
    assert.deepEqual(await sweep({ limit: 1, candidates: 2 }), { found: 2, sent: 1, skipped: 0, failed: 0 });
    assert.deepEqual(await state(waiting), FINISHED);
  });
});

describe("several copies of an order without its dates", () => {
  const forget = (order) => f.orders().where("id", order.id).update({ notified_at: null, posted_at: null, notify_claimed_at: null });
  const asText = ({ text }) => ({ text });
  const add = async (order, parts, { old = false, ids = parts.map(() => (messageId += 1)) } = {}) => {
    const posts = parts.map((part, index) => ({ ...part, messageId: ids[index] }));
    await registerOrderPosts(strapi, order.id, posts);
    if (old) await rowsOf(posts).update({ delivery_id: null });
    return posts;
  };
  const rowsOf = (posts) => f.db("order_posts").whereIn("channel_message_id", posts.map((post) => post.messageId));
  const layouts = async (order) => {
    const stored = await read(order);
    return [stored, { ...stored, address: "City ".repeat(500) }].map((source) => buildStoredOrderPosts(source, order.id));
  };
  const assertConflict = async (order) => {
    await strapi.db.settleTransactionHooks();
    await forget(order);
    const posts = await storedPosts(order);
    for (const again of [() => repost(order), () => deliver(order)]) {
      assert.equal((await again()).reason, "CONFLICT");
      await expireLease(order);
    }
    assert.deepEqual((await call(order, "claim-notification")).body.data, { id: order.id, claimed: false, notified: false });
    assert.deepEqual(await state(order), { ...PENDING, parts: null });
    assert.deepEqual(await storedPosts(order), posts);
    assert.deepEqual(telegram.messages, []);
  };
  const assertRecovered = async (order) => {
    await strapi.db.settleTransactionHooks();
    const posts = await storedPosts(order);
    for (const again of [() => repost(order), () => deliver(order)]) {
      await forget(order);
      assert.equal((await again()).outcome, "sent");
      assert.deepEqual(await state(order), FINISHED);
    }
    await strapi.db.settleTransactionHooks();
    assert.deepEqual(await storedPosts(order), posts);
    assert.deepEqual(telegram.messages, []);
  };

  for (const [name, firstAs, secondAs] of [
    ["with display data", (part) => part, (part) => part],
    ["of which one is older", asText, (part) => part],
    ["of an older sender", asText, asText],
  ]) {
    test(`copies ${name} in different layouts are recovered while they show the same lines`, async () => {
      const order = await longOrder();
      const [two, three] = await layouts(order);
      assert.deepEqual([two.length, three.length], [2, 3]);
      await add(order, two.map(firstAs));
      await add(order, three.map(secondAs));
      await assertRecovered(order);
    });

    test(`copies ${name} that show different lines set no dates`, async () => {
      const order = await longOrder();
      const stored = await read(order);
      const [two] = await layouts(order);
      const changed = { ...stored, order: stored.order.map((item, index) => (index ? item : { ...item, quantity: 2 })) };
      await add(order, two.map(firstAs));
      await add(order, buildStoredOrderPosts(changed, order.id).map(secondAs));
      await assertConflict(order);
    });
  }

  test("old copies in different layouts are told apart by the order and the marks of their parts", async () => {
    for (const mix of [([two, three]) => [two, three], ([two, three]) => [three, two, three]]) {
      const order = await longOrder();
      for (const parts of mix(await layouts(order))) await add(order, parts.map(asText), { old: true });
      await assertRecovered(order);
    }
  });

  test("old copies whose parts can be combined in several ways set no dates", async () => {
    const order = await longOrder();
    const [two] = await layouts(order);
    const [a, b, c, d] = Array.from({ length: 4 }, () => (messageId += 1));
    await add(order, two.map(asText), { old: true, ids: [a, c] });
    await add(order, two.map(asText), { old: true, ids: [b, d] });
    await assertConflict(order);
  });

  for (const [name, damage] of Object.entries({
    "has lost its text": { text: null },
    "has an empty text": { text: " " },
    "shows no lines": { text: "🔄\nPrivate Buyer" },
    "shows other totals": { text: (text) => text.replace(/(?<=сума:<\/b> )\d+/, "1") },
  })) {
    test(`a post that ${name} is not recovered, alone or next to a whole copy`, async () => {
      for (const old of [true, false]) {
        const order = await shortOrder();
        const [part] = (await render(order)).map(asText);
        const posts = await add(order, [part], { old });
        await rowsOf(posts).update(typeof damage.text === "function" ? { text: damage.text(part.text) } : damage);
        await assertConflict(order);
        await add(order, await render(order));
        await assertConflict(order);
      }
    });
  }

  const withItems = async (items) => {
    const order = await shortOrder();
    await f.orders().where("id", order.id).update({ order: JSON.stringify(items) });
    return { order, parts: await render(order) };
  };
  /** An order whose first part holds only the customer, because the address leaves no room for a line. */
  const headerAlone = async () => {
    const order = await shortOrder(1);
    const stored = await read(order);
    for (let size = 3000; size < 3900; size += 10) {
      const parts = buildStoredOrderPosts({ ...stored, address: "x".repeat(size) }, order.id);
      if (parts.length === 2 && parts[0].snapshot.lines.length === 0) return { order, parts };
    }
    return assert.fail("no address leaves the first part without lines");
  };
  const formats = [["with display data", (part) => part, false], ["of an older sender", asText, false], ["without an ID", asText, true]];

  for (const [name, as, old] of formats) {
    test(`a copy ${name} with a first part that shows no lines is recovered, also after a new header`, async () => {
      const { order, parts } = await headerAlone();
      await add(order, parts.map(as), { old });
      await assertRecovered(order);
      await f.updateOrder(order, { orderStatus: SHIPPED });
      await waitForHeader(order, `${EMOJI_BY_STATUS[SHIPPED]} ${SHIPPED}`);
      await forget(order);
      assert.equal((await deliver(order)).outcome, "sent");
      assert.deepEqual(await state(order), FINISHED);
    });

    for (const [damage, change] of Object.entries({
      "is blank": () => " ",
      "has lost its mark": (text) => text.replace(/^.*\(1\/2\)\n/m, ""),
      "has the mark of another part": (text) => text.replace("(1/2)", "(2/2)"),
      "has the mark of another copy": (text) => text.replace("(1/2)", "(1/3)"),
      "has the number of another order": (text) => text.replace(/№ \d+/, "№ 999999"),
      "is another text": () => "🔄\nPrivate Buyer",
    })) {
      test(`a copy ${name} whose first part ${damage} sets no dates`, async () => {
        const { order, parts } = await headerAlone();
        const [first] = await add(order, parts.map(as), { old });
        const text = change(first.text);
        assert.notEqual(text, first.text);
        await rowsOf([first]).update({ text });
        await assertConflict(order);
        await rowsOf([first]).update({ text: first.text, base_text: text });
        await assertConflict(order);
      });
    }
  }

  test("parts without marks are recovered only when their delivery is known", async () => {
    for (const old of [false, true]) {
      const { order, parts } = await headerAlone();
      const bare = parts.map(({ text }) => ({ text: text.replace(/^\s*№.*\n/m, "") }));
      assert.ok(bare.every(({ text }, index) => text !== parts[index].text));
      await add(order, bare, { old });
      await (old ? assertConflict : assertRecovered)(order);
    }
  });

  const gifts = [
    { name: "Old bowl", price: 99.5, quantity: 2, discount: 12.5 },
    { name: "Gift", price: 0, quantity: 1, discount: 0 },
  ];
  const lastValue = (label, value) => (text) => text.replace(new RegExp(`(<b>${label}:</b> +)[\\d.]+(?![^]*<b>${label}:)`), `$1${value}`);
  for (const [name, change] of [
    ...["broken", "0x0", "-0", "101", "Infinity", "."].map((value) => [`a discount of ${value}`, lastValue("Знижка", value)]),
    ...["broken", "0x0", "-0"].map((value) => [`a price of ${value}`, lastValue("Ціна", value)]),
    ...["0", "broken", "1.5"].map((value) => [`a quantity of ${value}`, lastValue("Кількість", value)]),
    ["a line without its name", (text) => text.replace("Gift", " ")],
    ["a line without its quantity", (text) => text.replace(/ *<b>Кількість:<\/b> 1\n/, "")],
  ]) {
    test(`an old text with ${name} sets no dates although its totals agree`, async () => {
      const { order, parts: [{ text }] } = await withItems(gifts);
      const changed = change(text);
      assert.notEqual(changed, text);
      const posts = await add(order, [{ text: changed }], { old: true });
      await assertConflict(order);
      await rowsOf(posts).update({ text });
      await assertRecovered(order);
    });
  }

  test("an old text with more lines than an order can have now is recovered", async () => {
    const count = MAX_ORDER_ITEMS + 5;
    const { order, parts: [{ text }] } = await withItems([{ name: "Old bowl", price: 150, quantity: 1 }]);
    const [block] = /-{22}\n +1️⃣[^]*?\n +-{22}/u.exec(text);
    const blocks = Array.from({ length: count }, (_, index) => block.replace(keycap(1), keycap(index + 1))).join(" ");
    await add(order, [{ text: text.replace(block, blocks).replaceAll(" 150 грн", ` ${150 * count} грн`) }], { old: true });
    await assertRecovered(order);
  });

  test("posts of an order over the current limits are recovered although it cannot be rendered any more", async () => {
    const order = await shortOrder();
    const setQuantity = (quantity) =>
      f.orders().where("id", order.id).update({ order: JSON.stringify([{ name: "Old bowl", price: 150, quantity }]) });
    await setQuantity(2);
    const [{ text }] = await render(order);
    await setQuantity(30);
    await assert.rejects(render(order));
    await add(order, [{ text: text.replace("Кількість:</b> 2", "Кількість:</b> 30").replaceAll(" 300 грн", " 4500 грн") }], { old: true });
    await assertRecovered(order);
  });

  test("a whole copy does not cover for one that misses a part or has damaged display data", async () => {
    const order = await longOrder();
    const parts = await render(order);
    const [, copy] = [await add(order, parts), await add(order, parts)];
    await assertRecovered(order);
    const { snapshot } = (await storedPosts(order)).at(-1);
    await rowsOf([copy[1]]).update({ snapshot: null });
    await assertConflict(order);
    await rowsOf([copy[1]]).update({ snapshot: JSON.stringify(snapshot) });
    await strapi.db.query(ORDER_POST_UID).delete({ where: { channelMessageId: copy[1].messageId } });
    await assertConflict(order);
  });
});

describe("a busy shop", () => {
  test("two new orders before every sweep hold up neither a delivery to finish nor each other", async (t) => {
    const older = await shortOrder();
    const restore = await refuseCommit(t, "order_posts", "new.part is not null");
    assert.equal((await deliver(older)).reason, "MARK");
    await restore();
    await f.updateOrder(older, { orderStatus: CONFIRMED });
    const texts = [telegram.messages[0].text];
    const fresh = [];
    for (let round = 0; round < 3; round += 1) {
      fresh.push(await shortOrder(1), await shortOrder(1));
      const { failed, sent } = await sweep({ limit: 2, candidates: 10 });
      assert.deepEqual([failed, sent], [0, 2]);
      assert.deepEqual(await state(older), FINISHED, `sweep ${round + 1}`);
    }
    const announced = telegram.messages.slice(1).map(({ text }) => Number(/№ (\d+)/.exec(text)[1]));
    assert.deepEqual(announced, fresh.slice(0, 5).map(({ id }) => id));
    assert.deepEqual([telegram.messages[0].text], texts);
  });
});

describe("copies and rendered data", () => {
  const resend = async (order, posts) => {
    const sent = posts.map((post) => ({ ...post, messageId: (messageId += 1) }));
    await registerOrderPosts(strapi, order.id, sent);
    return sent;
  };

  for (const shorterFirst of [true, false]) {
    test(`identical copies split differently agree when the ${shorterFirst ? "shorter" : "longer"} one is first`, async () => {
      const order = await longOrder();
      const stored = await read(order);
      const [two, three] = [stored, { ...stored, address: "City ".repeat(500) }].map((source) => buildStoredOrderPosts(source, order.id));
      assert.deepEqual([two.length, three.length], [2, 3]);
      const [first, second] = shorterFirst ? [two, three] : [three, two];
      const sent = await resend(order, first);
      await resend(order, second);
      const posted = await readPostedOrder(strapi, order.id);
      assert.deepEqual(posted.posts.map((post) => post.channelMessageId), sent.map((post) => post.messageId));
      assert.equal(posted.reference.lines.length, 14);
      assert.equal(await linesMatchPost(strapi, await read(order)), true);

      await f.updateOrder(order, { orderStatus: SHIPPED });
      await strapi.db.settleTransactionHooks();
      assert.equal(await linesMatchPost(strapi, await read(order)), true);
      const reversed = { ...stored, order: [...stored.order].reverse() };
      await resend(order, buildStoredOrderPosts(reversed, order.id));
      assert.equal(await linesMatchPost(strapi, await read(order)), false);
    });
  }

  test("an optional odId of 0 keeps the composite ID through the message and the registration", async () => {
    const order = await shortOrder();
    const items = (await f.storedItems(order)).map((item) => ({ ...item, odId: 0 }));
    await f.orders().where("id", order.id).update({ order: JSON.stringify(items) });
    assert.deepEqual(await deliver(order), { outcome: "sent" });
    const [post] = await storedPosts(order);
    assert.deepEqual(post.snapshot.lines.map(({ compositeId, odId }) => [compositeId, odId]), items.map(({ compositeId }) => [compositeId, 0]));
    assert.equal(await linesMatchPost(strapi, await read(order)), true);
  });

  test("the storefront and the CMS accept the same largest order and refuse the next one", async () => {
    const shop = load(join(SRC, "utils/helpers/stock.ts"));
    assert.deepEqual([shop.MAX_ORDER_ITEMS, shop.MAX_ITEM_QUANTITY], [MAX_ORDER_ITEMS, MAX_ITEM_QUANTITY]);
    const order = await shortOrder();
    const line = (index) => ({
      id: 2147483647, compositeId: `${index}`.padEnd(MAX_COMPOSITE_ID_LENGTH, "c"), odId: 2147483647,
      name: `${"<&>".repeat(70)} ${index}`, price: 99999, discount: 100, quantity: MAX_ITEM_QUANTITY,
    });
    const items = Array.from({ length: MAX_ORDER_ITEMS }, (_, index) => line(index));
    const stored = await read(order);
    const renderWith = (lines) => () => buildStoredOrderPosts({ ...stored, order: lines }, order.id);
    for (const lines of [
      [...items, line(20)], [{ ...line(0), quantity: MAX_ITEM_QUANTITY + 1 }],
      [{ ...line(0), compositeId: "c".repeat(MAX_COMPOSITE_ID_LENGTH + 1) }], [{ ...line(0), odId: 2147483648 }],
    ]) {
      assert.throws(renderWith(lines));
    }
    const parts = renderWith(items)();
    assert.ok(parts.length > 2);
    const [{ snapshot }] = parts;
    for (const change of [{ quantity: MAX_ITEM_QUANTITY + 1 }, { compositeId: "c".repeat(MAX_COMPOSITE_ID_LENGTH + 1) }]) {
      const broken = [{ ...parts[0], snapshot: { ...snapshot, lines: [{ ...snapshot.lines[0], ...change }, ...snapshot.lines.slice(1)] } }, ...parts.slice(1)];
      await expireLease(order);
      assert.equal((await call(order, "claim-notification", { delivery: { version: 1, owner: owner(), parts: broken } })).status, 400);
    }
    await expireLease(order);
    assert.deepEqual(await deliver(order, { render: renderWith(items) }), { outcome: "sent" });
    await strapi.db.settleTransactionHooks();
    assert.deepEqual((await storedPosts(order)).map((row) => row.snapshot), parts.map((part) => part.snapshot));
  });

  test("an order that cannot be rendered is reported as bad data, never as delivered, and lets others through", async () => {
    const legacy = async (change) => {
      const order = await shortOrder();
      const items = (await f.storedItems(order)).map((item, index) => (index ? item : { ...item, ...change }));
      await f.orders().where("id", order.id).update({ order: JSON.stringify(items) });
      return order;
    };
    const unidentified = async (count, change) => {
      const order = await shortOrder();
      const line = { name: "Old bowl", price: "150", quantity: "1", ...change };
      await f.orders().where("id", order.id).update({ order: JSON.stringify(Array(count).fill(line)) });
      return order;
    };
    const broken = [
      await legacy({ id: null, odId: null, compositeId: null }),
      await legacy({ quantity: 21 }),
      await unidentified(1, { quantity: MAX_ITEM_QUANTITY + 1 }),
      await unidentified(MAX_ORDER_ITEMS + 1),
      await legacy({ name: "x".repeat(5000) }),
      ...(await Promise.all([{}, [], [null], "{", [{ name: "Old", price: null, quantity: 1 }], [{ name: "Old", price: 100, quantity: 0 }],
        [{ name: " ", price: 100, quantity: 1 }], [{ name: "Old", price: 100, quantity: 1, discount: "half" }]].map(async (items) => {
        const order = await shortOrder();
        await f.orders().where("id", order.id).update({ order: JSON.stringify(items) });
        return order;
      }))),
    ];
    const good = await shortOrder();
    for (const order of broken) assert.equal((await repost(order)).reason, "DATA");
    assert.deepEqual(telegram.messages, []);
    assert.ok(logged.every((line) => !/Telegram/.test(line)), logged.join("\n"));
    for (const order of broken) assert.deepEqual(await state(order), { ...PENDING, parts: null });
    for (const order of broken) await expireLease(order);
    assert.deepEqual(await sweep({ limit: 1, candidates: 1 }), { found: 1, sent: 1, skipped: 0, failed: 0 });
    assert.deepEqual(await state(good), FINISHED);

    const largest = await unidentified(MAX_ORDER_ITEMS, { quantity: String(MAX_ITEM_QUANTITY) });
    telegram.messages = [];
    assert.equal((await repost(largest)).outcome, "sent");
    assert.equal([...telegram.messages.map(({ text }) => text).join("").matchAll(/Кількість:<\/b> 20\n/g)].length, MAX_ORDER_ITEMS);
    assert.deepEqual(await state(largest), FINISHED);
  });
});
