import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import { ORDER_UID, PROCESSING, createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";
import { fakeClient } from "./support/telegram-client.mjs";

const require = createRequire(import.meta.url);
const { createUpdateHandler } = require("../src/order-telegram/handler");
const { refreshOrderHeader, PostBodyError } = require("../src/order-telegram/header");
const { linesMatchPost, postsOf, registerOrderPosts, recordThread } = require("../src/order-telegram/posts");
const { ORDER_POST_UID } = require("../src/order-telegram/content-types");
const { readTracking } = require("../src/order-tracking/store");
const { changeOrderItems, orderAmounts } = require("../src/api/order/utils/order-item-changes");
const { REASON, REPLIES } = require("../src/order-telegram/texts");

const config = { channelId: -100101, groupId: -100102 };
let app, strapi, f, token, client, handler;
let sequence = 3000;
before(async () => {
  app = await startStrapi({ name: "order_post_snapshot", listen: true });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
  token = (await strapi.service("admin::api-token-content-api").create({
    name: "storefront-mark", description: "", type: "custom", lifespan: null,
    permissions: ["api::order.order.markNotified"],
  })).accessKey;
});
after(() => app?.stop());
beforeEach(() => {
  client = fakeClient();
  strapi.orderTelegramClient = client;
  strapi.config.set("order-telegram", { ...config });
  handler = createUpdateHandler(strapi, { client, config });
});

const mark = (order, posts) => fetch(`${app.url}/api/orders/${order.id}/mark-notified`, {
  method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
  body: JSON.stringify({ posts }),
});
const read = (order) => strapi.db.query(ORDER_UID).findOne({ where: { id: order.id } });
const matches = async (order) => linesMatchPost(strapi, await read(order));
const handle = (thread, text) => handler.handle({ message: {
  message_id: ++sequence, message_thread_id: thread, chat: { id: config.groupId },
  from: { id: 501, first_name: "Admin" }, text, date: 1797255000,
} });

const makeOrder = async () => {
  const products = [await f.catalog.coal(6), await f.catalog.coal(6)];
  const order = await f.createOrder(products.map(({ compositeId }) => ({ compositeId, quantity: 2 })));
  const items = await f.storedItems(order);
  assert.notEqual(items[0].compositeId, items[1].compositeId);
  return { ...order, items, products };
};

const render = (items, { split = false, padding = "", translated = false } = {}) => {
  const totals = orderAmounts(items);
  const groups = split ? [[items[0]], items.slice(1)] : [items];
  let position = 0;
  return groups.map((group, i) => {
    const rows = [i ? "" : `🔄 ${PROCESSING}`, "Client " + padding, "-----"];
    const lines = group.map(({ id, compositeId, odId, name, price, discount, quantity }) => {
      position += 1;
      const titleLine = rows.length;
      rows.push(` ${position}️⃣ <b>Назва:</b> ${name}`, `  <b>Кількість:</b> ${quantity}`,
        `  <b>Ціна:</b>  ${price}грн`, `  <b>Знижка:</b> ${discount}%`, "-----");
      return { position, titleLine, id, compositeId, odId, name, price, discount, quantity };
    });
    let summary = null;
    if (i === groups.length - 1) {
      rows.push("-----");
      summary = { startLine: rows.length, totalsLine: rows.length + 2 };
      rows.push("<b>Промокод:</b> -", "0%", `💵 <b>Загальна сума:</b> ${totals.amount} грн`,
        `💵 <b>Загальна сума зі знижкою:</b> ${totals.amountWithDiscount} грн`, "admin link");
    }
    const text = rows.join("\n");
    return {
      messageId: ++sequence, text: translated ? text.replaceAll("Назва:", "Товар:").replaceAll("Кількість:", "Qty:").replaceAll("Загальна сума", "Total") : text,
      snapshot: { version: 1, part: i + 1, total: groups.length, lines, summary },
    };
  });
};

test("display snapshot from HTTP stays immutable across edits, thread upserts and stale registration retries", async () => {
  const order = await makeOrder();
  const posts = render(order.items, { split: true, translated: true });
  const thread = ++sequence;
  await recordThread(strapi, { channelMessageId: posts[1].messageId, threadMessageId: thread });
  const response = await mark(order, posts);
  assert.equal(response.status, 200);
  await strapi.db.settleTransactionHooks();
  const saved = await postsOf(strapi, order.id);
  assert.deepEqual(saved.map((post) => post.snapshot), posts.map((post) => post.snapshot));
  assert.equal(strapi.contentType(ORDER_POST_UID).attributes.snapshot.private, true);
  assert.equal(await matches(order), true);
  await f.orders().where("id", order.id).update({ paid: true, refund: "partial", refund_amount: 10 });
  assert.equal(await handle(thread, "➖ 2 x1"), "items");
  const changed = await postsOf(strapi, order.id);
  assert.match(changed[0].text, /^🔄 В обробці · 💳 оплачено · 💸 повернено 10 грн\n/);
  assert.match(changed[1].text, /Qty:<\/b> 1 \(було 2,/);
  assert.match(changed[1].text, /Total:<\/b> 300 грн \(було 400\)/);
  assert.equal(await matches(order), true);
  const retry = render([...order.items].reverse(), { split: true });
  retry.forEach((post, i) => { post.messageId = posts[i].messageId; });
  await registerOrderPosts(strapi, order.id, retry);
  await registerOrderPosts(strapi, order.id, posts.map(({ messageId }) => ({ messageId, text: "legacy" })));
  assert.deepEqual(await postsOf(strapi, order.id), changed);
  assert.equal(await handle(thread, "➕ 2"), "items");
  assert.equal((await postsOf(strapi, order.id))[1].text, posts[1].text);
  assert.equal(await handle(thread, "📦 20450000000001: 2"), "tracking");
  assert.deepEqual((await readTracking(f.db, order.id)).shipments[0].positions, [2]);
});

test("display snapshot blocks stock and positional tracking after an identical-looking swap before first registration", async () => {
  const order = await makeOrder();
  const posts = render(order.items);
  await f.orders().where("id", order.id).update({ order: JSON.stringify([...order.items].reverse()) });
  await registerOrderPosts(strapi, order.id, posts);
  const thread = ++sequence;
  await recordThread(strapi, { channelMessageId: posts[0].messageId, threadMessageId: thread });
  const beforeStock = await Promise.all(order.products.map(f.stock));
  assert.equal(await handle(thread, "🚫 1"), "rejected");
  assert.equal(await handle(thread, "📦 20450000000002: 1"), "rejected");
  assert.deepEqual(client.calls.filter(({ method }) => method === "sendMessage").map(({ params }) => params.text),
    [REPLIES.itemsEdited, REPLIES.itemsEdited]);
  assert.deepEqual(await Promise.all(order.products.map(f.stock)), beforeStock);
  assert.deepEqual((await readTracking(f.db, order.id)).shipments, []);
  assert.deepEqual(await f.storedItems(order), [...order.items].reverse());
  assert.equal(await matches(order), false);
  assert.deepEqual((await postsOf(strapi, order.id))[0].snapshot, posts[0].snapshot);
});

test("display snapshot compares every line and rejects corrupted stored versions even after a change", async () => {
  const order = await makeOrder();
  const posts = render(order.items);
  await registerOrderPosts(strapi, order.id, posts);
  const current = await read(order);
  for (const [key, value] of Object.entries({
    id: 123456, compositeId: "other", odId: 123456, quantity: 1, price: 101, discount: 10, name: "Other",
  })) {
    const items = [{ ...order.items[0], [key]: value }, order.items[1]];
    assert.equal(await linesMatchPost(strapi, { ...current, order: items }), false, key);
  }
  assert.equal(await linesMatchPost(strapi, { ...current, order: JSON.stringify(order.items) }), true);
  await changeOrderItems(strapi, order.id, {
    kind: "remove", reason: REASON.clientRefused, lines: [{ position: 1, quantity: 1 }],
  });
  assert.equal(await matches(order), true);
  const after = await read(order);
  const changed = await f.storedItems(order);
  const mismatched = [{ ...changed[0], compositeId: changed[1].compositeId }, changed[1]];
  assert.equal(await linesMatchPost(strapi, { ...after, order: mismatched }), false);
  assert.equal(await linesMatchPost(strapi, { ...after, originalItems: [...order.items].reverse() }), false);
  const [saved] = await postsOf(strapi, order.id);
  await strapi.db.query(ORDER_POST_UID).update({
    where: { id: saved.id }, data: { snapshot: { ...posts[0].snapshot, version: 2 } },
  });
  assert.equal(await matches(order), false);
  await f.orders().where("id", order.id).update({ paid: true });
  await assert.rejects(refreshOrderHeader(strapi, order.id), PostBodyError);
  const [updated] = await postsOf(strapi, order.id);
  assert.match(updated.text, /💳 оплачено/);
  assert.equal(updated.text.slice(updated.text.indexOf("\n")), posts[0].text.slice(posts[0].text.indexOf("\n")));
  await strapi.db.query(ORDER_POST_UID).update({ where: { id: saved.id }, data: { snapshot: null } });
  assert.equal(await matches(order), false, "a lost structured payload must not restore the legacy bypass");
});

test("display snapshot rejects invalid or mixed parts over HTTP and never falls back to the legacy parser", async () => {
  const order = await makeOrder();
  const valid = render(order.items, { split: true });
  const bad = [
    (parts) => parts.reverse(),
    (parts) => parts.pop(),
    ([p]) => { p.snapshot = null; },
    ([p]) => { delete p.snapshot; },
    ([p]) => { p.snapshot.version = 2; },
    ([p]) => { p.snapshot.lines[0].position = 2; },
    ([p]) => { p.snapshot.lines[0].titleLine = 0; },
    ([p]) => { p.snapshot.lines[0].quantity = 0; },
    ([p]) => { p.snapshot.lines[0].name = "Wrong"; },
    ([p]) => { p.text = p.text.replace("> Coal", "> Other Coal"); },
    ([p]) => { Object.assign(p.snapshot.lines[0], { id: null, compositeId: null, odId: null }); },
    ([p]) => { p.snapshot.lines[0].discount = 101; },
    ([p]) => { p.snapshot.lines[0].price = -1; },
    ([p]) => { p.snapshot.lines[0].compositeId = "x".repeat(201); },
    ([p]) => { p.snapshot.lines[0].extra = "unexpected metadata"; },
    ([, q]) => { q.snapshot.summary.totalsLine = 1000; },
    ([, q]) => { q.text = q.text.replace("400 грн", "1 грн"); },
    ([p, q]) => { q.messageId = p.messageId; },
    ([p, q]) => { [p.text, q.text] = [q.text, p.text]; },
  ];
  for (const corrupt of bad) {
    const posts = structuredClone(valid);
    corrupt(posts);
    const response = await mark(order, posts);
    assert.equal(response.status, 400, String(corrupt));
    await response.text();
    await assert.rejects(registerOrderPosts(strapi, order.id, posts), /invalid/i);
  }
  assert.deepEqual(await postsOf(strapi, order.id), []);
});

test("display snapshot preserves stable added positions and overflow continuations across removals", async () => {
  const order = await makeOrder();
  const [base] = render(order.items, { translated: true });
  const [post] = render(order.items, { padding: "x".repeat(4040 - base.text.length), translated: true });
  await registerOrderPosts(strapi, order.id, [post]);
  const extra = await f.createProduct({ name: "A & <B>", stock: 5 });
  const result = await changeOrderItems(strapi, order.id, {
    kind: "add", lines: [{ compositeId: extra.compositeId, odId: extra.odId, quantity: 2 }],
  });
  assert.equal(result.outcome, "changed");
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  assert.equal(await matches(order), true);
  const [first, continuation] = await postsOf(strapi, order.id);
  assert.match(first.text, /Total:<\/b> 600 грн/);
  assert.equal(continuation.baseText, "");
  assert.match(continuation.text, /3️⃣ .*A &amp; &lt;B&gt; .*➕/);
  await changeOrderItems(strapi, order.id, {
    kind: "remove", reason: REASON.clientRefused, lines: [{ position: 3, quantity: null }],
  });
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const updated = await postsOf(strapi, order.id);
  assert.equal(updated.length, 2);
  assert.equal(updated[1].channelMessageId, continuation.channelMessageId);
  assert.match(updated[1].text, /3️⃣ <s>.*<\/s>/);
  assert.ok(updated.every(({ text }) => text.length <= 4096));
  assert.equal(await matches(order), true);
});

test("display snapshot moves translated totals out of a full post and keeps them on subsequent refreshes", async () => {
  const order = await makeOrder();
  const [base] = render(order.items, { translated: true });
  const [post] = render(order.items, { translated: true, padding: "x".repeat(4094 - base.text.length) });
  await registerOrderPosts(strapi, order.id, [post]);
  await changeOrderItems(strapi, order.id, {
    kind: "remove", reason: REASON.clientRefused, lines: [{ position: 2, quantity: 1 }],
  });
  assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
  const [first, continuation] = await postsOf(strapi, order.id);
  assert.doesNotMatch(first.text, /Total:|було/);
  assert.match(first.text, /Qty:<\/b> 1 \(➖/);
  assert.match(continuation.text, /Total:<\/b> 300 грн/);
  assert.match(continuation.text, /Total зі знижкою:<\/b> 300 грн/);
  assert.equal(await refreshOrderHeader(strapi, order.id), "unchanged");
  assert.ok(client.calls.every(({ params }) => params.text.length <= 4096));
});

test("display snapshot rejects conflicting reposts when two threads disagree about the product in a position", async () => {
  const order = await makeOrder();
  const posts = render(order.items);
  await registerOrderPosts(strapi, order.id, posts);
  await registerOrderPosts(strapi, order.id, render(order.items, { translated: true }));
  assert.equal(await matches(order), true);
  const different = render([...order.items].reverse());
  await registerOrderPosts(strapi, order.id, different);
  assert.equal((await postsOf(strapi, order.id))[0].channelMessageId, posts[0].messageId);
  assert.equal(await matches(order), false);
});
