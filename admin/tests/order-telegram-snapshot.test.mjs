import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { CANCELLED, DONE, ORDER_UID, PROCESSING, captureErrorLogs, createOrderFixtures } from "./order-fixtures.mjs";
import { startStrapi } from "./support/strapi.mjs";
import { SRC, load } from "./support/storefront-modules.mjs";
import { fakeClient } from "./support/telegram-client.mjs";

const require = createRequire(import.meta.url);
const { buildStoredOrderPosts } = load(join(SRC, "lib/orderNotifier.ts"));
const { createUpdateHandler } = require("../src/order-telegram/handler");
const { refreshOrderHeader, PostBodyError } = require("../src/order-telegram/header");
const { linesMatchPost, postsOf, registerOrderPosts, recordThread } = require("../src/order-telegram/posts");
const { ORDER_POST_UID } = require("../src/order-telegram/content-types");
const { readTracking } = require("../src/order-tracking/store");
const { changeOrderItems, orderAmounts } = require("../src/api/order/utils/order-item-changes");
const { PAYMENT_HEADER, PAYMENT_REPLIES, REASON, REPLIES } = require("../src/order-telegram/texts");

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
  const byPosition = items.map((item) => products.find((product) => product.compositeId === item.compositeId));
  return { ...order, items, products: byPosition };
};

const render = (items, { split = false, padding = "", translated = false, orderId } = {}) => {
  const totals = orderAmounts(items);
  const groups = split ? [[items[0]], items.slice(1)] : [items];
  let position = 0;
  return groups.map((group, i) => {
    const number = orderId ? [`    № ${orderId}${groups.length > 1 ? ` (${i + 1}/${groups.length})` : ""}`] : [];
    const rows = [i ? "" : `🔄 ${PROCESSING}`, ...number, "Client " + padding, "-----"];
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

test("cost snapshots bind the original terms through edits, additions, restores and a full refund", async () => {
  const { order, cost, positionOf } = await f.createCostOrder();
  const initial = await read(order);
  const posts = buildStoredOrderPosts(initial, order.id).map((post) => ({ ...post, messageId: ++sequence }));
  const [base] = posts;
  const position = positionOf(cost);
  assert.match(base.text, /До сплати:<\/b> 406\.90 грн/);
  const corrupt = structuredClone(posts);
  corrupt[0].snapshot.lines.find((line) => line.promoPricing.status === "fallback").promoPricing.status = "regular";
  assert.equal((await mark(order, corrupt)).status, 409);
  assert.equal((await mark(order, posts.map(({ text, messageId }) => ({ text, messageId })))).status, 409);
  assert.deepEqual(await postsOf(strapi, order.id), []);
  assert.equal((await mark(order, posts)).status, 200);
  await strapi.db.settleTransactionHooks();
  const thread = ++sequence;
  await recordThread(strapi, { channelMessageId: base.messageId, threadMessageId: thread });
  const text = async () => (await postsOf(strapi, order.id))[0].text;
  assert.equal(await matches(order), true);
  assert.equal(await handle(thread, "➖ " + position + " x1"), "items");
  assert.match(await text(), /До сплати:<\/b> 283\.45 грн \(було 406\.90\)/);
  const after = await read(order);
  after.order.find((line) => line.position === position).promoPricing.packingKop = 0;
  assert.equal(await linesMatchPost(strapi, after), false);
  assert.equal(await handle(thread, "➖ " + position), "items");
  assert.match(await text(), /Пакування:<\/b> 0 грн \(було 20\)/);
  assert.match(await text(), /До сплати:<\/b> 140 грн \(було 406\.90\)/);
  assert.equal(await registerOrderPosts(strapi, order.id, posts), 1);
  assert.equal(await matches(order), true);
  assert.equal(await handle(thread, "➕ " + position), "items");
  assert.equal(await text(), base.text);
  const added = await changeOrderItems(strapi, order.id, {
    kind: "add", lines: [{ compositeId: cost.compositeId, odId: cost.odId, quantity: 1 }],
  });
  assert.equal(added.outcome, "changed");
  await refreshOrderHeader(strapi, order.id);
  assert.equal(await matches(order), true);
  assert.match(await text(), /4️⃣ .*➕.*\n.*\n.*\n<b>Сума:<\/b> 123\.45 грн/);
  assert.match(await text(), /До сплати:<\/b> 530\.35 грн/);
  assert.equal(await handle(thread, "➖ 4"), "items");
  assert.match(await text(), /До сплати:<\/b> 406\.90 грн/);
  assert.equal(await handle(thread, "💸"), "payment");
  assert.equal((await read(order)).refund, "full");
  assert.equal(client.calls.filter(({ method }) => method === "sendMessage").at(-1).params.text, PAYMENT_REPLIES.full(406.9));
  const [saved] = await postsOf(strapi, order.id);
  assert.deepEqual(saved.snapshot, base.snapshot);
  assert.equal(saved.baseText, base.text);
});

test("display snapshot from HTTP stays immutable across edits, thread upserts and stale registration retries", async () => {
  const order = await makeOrder();
  const posts = render(order.items, { split: true, translated: true, orderId: order.id });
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
  const retry = render([...order.items].reverse(), { split: true, orderId: order.id });
  retry.forEach((post, i) => { post.messageId = posts[i].messageId; });
  for (const conflicting of [retry, posts.map(({ messageId }) => ({ messageId, text: "legacy" }))]) {
    await assert.rejects(registerOrderPosts(strapi, order.id, conflicting), { name: "PostConflictError" });
  }
  assert.equal(await registerOrderPosts(strapi, order.id, posts), 2);
  assert.deepEqual(await postsOf(strapi, order.id), changed);
  assert.equal(await handle(thread, "➕ 2"), "items");
  assert.equal((await postsOf(strapi, order.id))[1].text, posts[1].text);
  assert.equal(await handle(thread, "📦 20450000000001: 2"), "tracking");
  assert.deepEqual((await readTracking(f.db, order.id)).shipments[0].positions, [2]);
});

test("display snapshot has to be complete and unchanged for a repeated registration", async () => {
  const order = await makeOrder();
  const posts = render(order.items, { split: true });
  await registerOrderPosts(strapi, order.id, posts);
  const [, second] = await strapi.db.query(ORDER_POST_UID).findMany({ where: { order: { id: order.id } }, orderBy: { part: "asc" } });
  const { id, snapshot, snapshotVersion } = second;
  const update = (data) => strapi.db.query(ORDER_POST_UID).update({ where: { id }, data });
  for (const damage of [
    { snapshot: null, snapshotVersion: null }, { snapshot: null }, { snapshotVersion: null }, { snapshotVersion: 2 },
  ]) {
    await update(damage);
    await assert.rejects(registerOrderPosts(strapi, order.id, posts), { name: "PostConflictError" }, JSON.stringify(damage));
    await update({ snapshot, snapshotVersion });
  }
  await assert.rejects(registerOrderPosts(strapi, order.id, [posts[0]]));
  const [, replaced] = render(order.items, { split: true });
  await assert.rejects(registerOrderPosts(strapi, order.id, [posts[0], replaced]), { name: "PostConflictError" });
  assert.equal(await strapi.db.query(ORDER_POST_UID).count({ where: { channelMessageId: replaced.messageId } }), 0);
  assert.equal(await registerOrderPosts(strapi, order.id, posts), 2);

  const [plain] = render(order.items);
  await registerOrderPosts(strapi, order.id, [{ messageId: plain.messageId, text: plain.text }]);
  await assert.rejects(registerOrderPosts(strapi, order.id, [plain]), { name: "PostConflictError" });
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
  const valid = render(order.items, { split: true, orderId: order.id });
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
  assert.equal((await mark(order, valid)).status, 200);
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

test("display snapshot header-only refunds and status changes work after a cancelled order was edited", async (t) => {
  const order = await makeOrder();
  const [post] = render(order.items);
  await registerOrderPosts(strapi, order.id, [post]);
  const thread = ++sequence;
  await recordThread(strapi, { channelMessageId: post.messageId, threadMessageId: thread });
  const errors = captureErrorLogs(strapi);
  t.after(errors.restore);
  await f.orders().where("id", order.id).update({ paid: true });
  await f.updateOrder(order, { orderStatus: CANCELLED });
  await f.updateOrder(order, { order: [{ ...order.items[0], quantity: 1 }, order.items[1]] });
  await strapi.db.settleTransactionHooks();
  assert.equal(await handle(thread, "➖ 1"), "rejected");
  assert.equal(await handle(thread, "💸"), "payment");
  assert.equal(await handle(thread, "🔄"), "changed");
  assert.equal(await matches(order), false);
  assert.equal(await handle(thread, "✅"), "changed");
  await strapi.db.settleTransactionHooks();
  const [updated] = await postsOf(strapi, order.id);
  assert.ok(updated.header.startsWith(`✅ ${DONE} · ${PAYMENT_HEADER.full}`));
  assert.equal(updated.text.slice(updated.header.length), post.text.slice(post.text.indexOf("\n")));
  assert.deepEqual(client.calls.filter(({ method }) => method === "sendMessage").map(({ params }) => params.text),
    [REPLIES.orderCancelled, PAYMENT_REPLIES.full(300)]);
  assert.deepEqual(errors.logged, []);
  await strapi.db.query(ORDER_POST_UID).update({ where: { id: updated.id }, data: { snapshot: null } });
  await assert.rejects(refreshOrderHeader(strapi, order.id), PostBodyError);
});

const legacyCopy = (items, options) => render(items, options).map(({ messageId, text }) => ({ messageId, text }));

test("a single unmarked historical layout still supports position changes", async () => {
  const order = await makeOrder();
  const parts = legacyCopy(order.items, { split: true });
  await registerOrderPosts(strapi, order.id, parts);
  await f.db("order_posts").whereIn("channel_message_id", parts.map((p) => p.messageId)).update({ delivery_id: null });
  const thread = ++sequence;
  await recordThread(strapi, { channelMessageId: parts[1].messageId, threadMessageId: thread });
  assert.equal(await matches(order), true);
  assert.equal(await handle(thread, "➖ 2 x1"), "items");
  assert.deepEqual((await f.storedItems(order)).map((item) => item.quantity), [2, 1]);
  assert.deepEqual(await f.stock(order.products[0]), [4, 4, 4, 4]);
  assert.deepEqual(await f.stock(order.products[1]), [5, 5, 5, 5]);
  assert.match((await postsOf(strapi, order.id))[1].text, /1 \(було 2,/);
});

for (const legacyFirst of [true, false]) {
  test(`display snapshot mixed copies keep the oldest ${legacyFirst ? "legacy" : "structured"} layout and check IDs`, async () => {
    const order = await makeOrder();
    const legacy = () => legacyCopy(order.items, { split: true, padding: "\nextra row" });
    const structured = () => render(order.items, { split: true, translated: true });
    const [first, next] = legacyFirst ? [legacy(), structured()] : [structured(), legacy()];
    await registerOrderPosts(strapi, order.id, first);
    await registerOrderPosts(strapi, order.id, next);
    const thread = ++sequence;
    await recordThread(strapi, { channelMessageId: next[1].messageId, threadMessageId: thread });
    assert.equal(await linesMatchPost(strapi, { ...order, order: [...order.items].reverse() }), false);
    assert.equal(await handle(thread, "➖ 2 x1"), "items");
    const saved = await postsOf(strapi, order.id);
    assert.deepEqual(saved.map((p) => p.channelMessageId), first.map((p) => p.messageId));
    assert.equal(saved[1].baseText, first[1].text);
    assert.match(saved[1].text, /1 \(було 2,/);
    assert.equal(await matches(order), true);
    await registerOrderPosts(strapi, order.id, render([...order.items].reverse(), { split: true }));
    assert.equal(await matches(order), false);
  });

  test(`display snapshot mixed copies allow a split repost after one ${legacyFirst ? "legacy" : "structured"} part`, async () => {
    const order = await makeOrder();
    const first = (legacyFirst ? legacyCopy : render)(order.items, {
      padding: "x".repeat(4040 - render(order.items)[0].text.length),
    });
    const next = legacyFirst ? render(order.items, { split: true }) : legacyCopy(order.items, { split: true });
    await registerOrderPosts(strapi, order.id, first);
    await registerOrderPosts(strapi, order.id, next);
    assert.equal(await matches(order), true);
    await changeOrderItems(strapi, order.id, {
      kind: "remove", reason: REASON.clientRefused, lines: [{ position: 2, quantity: 1 }],
    });
    assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
    assert.deepEqual(client.calls.filter(({ method }) => method === "editMessageText").map(({ params }) => params.message_id),
      [first[0].messageId]);
    assert.equal(await matches(order), true);
    const { compositeId, odId } = order.items[0];
    await changeOrderItems(strapi, order.id, { kind: "add", lines: [{ compositeId, odId, quantity: 1 }] });
    assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
    const [, continuation] = await postsOf(strapi, order.id);
    assert.notEqual(continuation.channelMessageId, next[1].messageId);
    assert.equal(continuation.baseText, "");
    assert.match(continuation.text, /3️⃣ .*➕/);
    assert.equal(await refreshOrderHeader(strapi, order.id), "unchanged");
    assert.equal(await matches(order), true);
  });
}

for (const [old, split] of [[true, false], [true, true], [false, true]]) {
  test(`display of legacy copies ${old ? "without an ID" : "with an ID"} and ${split ? "different" : "equal"} sizes follows edits and keeps the texts as sent`, async () => {
    const order = await makeOrder();
    const named = { orderId: order.id };
    const full = () => legacyCopy(order.items, { ...named, padding: "x".repeat(4040 - render(order.items, named)[0].text.length) });
    const first = full();
    const second = split ? legacyCopy(order.items, { ...named, split }) : full();
    for (const copy of [first, second]) await registerOrderPosts(strapi, order.id, copy);
    if (old) {
      await f.db("order_posts").whereIn("channel_message_id", [...first, ...second].map((post) => post.messageId)).update({ delivery_id: null });
    }
    const [original] = await postsOf(strapi, order.id);
    assert.deepEqual([original.channelMessageId, original.text], [first[0].messageId, first[0].text]);
    assert.equal(Object.hasOwn(original, "snapshot"), false);
    assert.equal(await matches(order), true);

    const extra = await f.createProduct({ name: "Added item", stock: 5 });
    await changeOrderItems(strapi, order.id, {
      kind: "add", lines: [{ compositeId: extra.compositeId, odId: extra.odId, quantity: 1 }],
    });
    assert.equal(await refreshOrderHeader(strapi, order.id), "updated");
    const [, continuation, ...rest] = await postsOf(strapi, order.id);
    assert.deepEqual([continuation.part, continuation.baseText, rest], [2, "", []]);
    assert.match(continuation.text, /3️⃣ .*Added item/);
    await changeOrderItems(strapi, order.id, {
      kind: "remove", reason: REASON.clientRefused, lines: [{ position: 1, quantity: 1 }, { position: 3, quantity: null }],
    });
    await f.updateOrder(order, { orderStatus: DONE });
    await strapi.db.settleTransactionHooks();
    await refreshOrderHeader(strapi, order.id);
    const edited = await postsOf(strapi, order.id);
    assert.ok(edited[0].text.startsWith(`✅ ${DONE}`));
    assert.match(edited[0].text, /<b>Кількість:<\/b> 1 \(/);
    assert.equal(edited[0].baseText, first[0].text);
    assert.equal(edited[1].channelMessageId, continuation.channelMessageId);
    assert.match(edited[1].text, /3️⃣ <s>.*Added item/);

    for (const copy of [first, second]) assert.equal(await registerOrderPosts(strapi, order.id, copy), copy.length);
    for (const changed of [[{ ...first[0], text: first[0].text.replace("Client", "Buyer") }], [...first, { messageId: edited[1].channelMessageId, text: edited[1].text }]]) {
      await assert.rejects(registerOrderPosts(strapi, order.id, changed), { name: "PostConflictError" });
    }
    assert.deepEqual(await postsOf(strapi, order.id), edited);
  });
}

test("old copies are not confirmed when the display snapshot of a part names another place than its text", async () => {
  const order = await makeOrder();
  const copies = [0, 1].map(() => render(order.items, { split: true, orderId: order.id }));
  const again = (copy) => registerOrderPosts(strapi, order.id, copy);
  for (const copy of copies) await again(copy);
  await f.db("order_posts").whereIn("channel_message_id", copies.flat().map((post) => post.messageId)).update({ delivery_id: null });
  for (const copy of copies) assert.equal(await again(copy), 2);
  const { messageId, snapshot } = copies[1][0];
  for (const place of [{ part: 2 }, { total: 3 }]) {
    await f.db("order_posts").where("channel_message_id", messageId).update({ snapshot: JSON.stringify({ ...snapshot, ...place }) });
    for (const copy of copies) await assert.rejects(again(copy), { name: "PostConflictError" });
  }
});

test("display snapshot mixed copies reject a different legacy line or damaged secondary metadata", async () => {
  const order = await makeOrder();
  const posts = render(order.items);
  await registerOrderPosts(strapi, order.id, posts);
  const copy = render(order.items);
  await registerOrderPosts(strapi, order.id, copy);
  copy[0].snapshot.lines[0].titleLine += 1;
  await strapi.db.query(ORDER_POST_UID).update({
    where: { channelMessageId: copy[0].messageId }, data: { snapshot: copy[0].snapshot },
  });
  assert.equal(await matches(order), false);
  await strapi.db.query(ORDER_POST_UID).update({
    where: { channelMessageId: copy[0].messageId }, data: { snapshot: posts[0].snapshot },
  });
  assert.equal(await matches(order), true);
  await registerOrderPosts(strapi, order.id, legacyCopy([order.items[0], { ...order.items[1], price: 101 }]));
  assert.equal(await matches(order), false);
});

test("display snapshot ID repairs after an item change work for tracking, stock and body refresh", async () => {
  const order = await makeOrder();
  const [target, other] = order.items;
  const original = [{ ...target, compositeId: `${target.odId}-old-slug` }, { ...other, compositeId: null }];
  await f.orders().where("id", order.id).update({ order: JSON.stringify(original) });
  const [post] = render(original);
  await registerOrderPosts(strapi, order.id, [post]);
  const thread = ++sequence;
  await recordThread(strapi, { channelMessageId: post.messageId, threadMessageId: thread });
  assert.equal(await linesMatchPost(strapi, { ...order, order: order.items }), false);
  assert.equal(await handle(thread, "➖ 1 x1"), "items");
  await f.updateOrder(order, { orderStatus: CANCELLED });
  const [partial, legacy] = await f.storedItems(order);
  const fixed = { ...partial, compositeId: target.compositeId };
  const remaining = { ...legacy, compositeId: other.compositeId };
  await f.updateOrder(order, { order: [fixed, remaining] });
  await f.updateOrder(order, { orderStatus: PROCESSING });
  await strapi.db.settleTransactionHooks();
  const current = await read(order);
  for (const change of [{ compositeId: other.compositeId }, { price: 101 }, { quantity: 2 }, { discount: 10 }, { position: 2 }]) {
    assert.equal(await linesMatchPost(strapi, { ...current, order: [{ ...fixed, ...change }, remaining] }), false);
  }
  assert.equal(await handle(thread, "📦 20450000000003: 1"), "tracking");
  assert.deepEqual((await readTracking(f.db, order.id)).shipments[0].positions, [1]);
  assert.equal(await handle(thread, "➖ 1 x1"), "items");
  assert.deepEqual(await f.stock(order.products[0]), [6, 6, 6, 6]);
  assert.deepEqual(await f.stock(order.products[1]), [4, 4, 4, 4]);
  assert.match((await postsOf(strapi, order.id))[0].text, /1️⃣ <s>/);
  assert.equal(await handle(thread, "➕ 1"), "items");
  assert.equal((await f.storedItems(order))[0].compositeId, target.compositeId);
  assert.equal(await matches(order), true);
});

test("display snapshot ID repairs see pending order changes and product renames under the caller's lock", async () => {
  const order = await makeOrder();
  await registerOrderPosts(strapi, order.id, render(order.items));
  await strapi.db.transaction(async ({ trx }) => {
    const result = await changeOrderItems(strapi, order.id, {
      kind: "remove", reason: REASON.clientRefused, lines: [{ position: 1, quantity: 1 }],
    });
    assert.equal(result.outcome, "changed");
    const [target] = order.items;
    const compositeId = `${target.odId}-renamed`;
    await trx("products").where("composite_id", target.compositeId).update({ composite_id: compositeId });
    const current = await read(order);
    const [first, second] = current.order;
    const corrected = [{ ...first, compositeId }, second];
    await trx("orders").where("id", order.id).update({ order: JSON.stringify(corrected) });
    assert.equal(await matches(order), true);
  });
});

test("a structured refresh uses one committed snapshot and catches up across a concurrent item change", async (t) => {
  const order = await makeOrder();
  const posts = render(order.items, { split: true, translated: true });
  await registerOrderPosts(strapi, order.id, posts);
  const remove = (position) => changeOrderItems(strapi, order.id, {
    kind: "remove", reason: REASON.clientRefused, lines: [{ position, quantity: 1 }],
  });
  await remove(1);
  const reached = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const unsubscribe = strapi.db.lifecycles.subscribe({
    models: [ORDER_UID],
    async afterFindOne({ result }) {
      if (result?.id !== order.id) return;
      unsubscribe();
      reached.resolve();
      await resume.promise;
    },
  });
  t.after(unsubscribe);
  const refresh = refreshOrderHeader(strapi, order.id);
  await reached.promise;
  try {
    await remove(2);
  } finally {
    resume.resolve();
  }
  assert.equal(await refresh, "updated");
  const saved = await postsOf(strapi, order.id);
  const edited = client.calls.filter(({ method }) => method === "editMessageText");
  assert.equal(edited.length, 2);
  assert.deepEqual(saved.map(({ text }) => text), edited.map(({ params }) => params.text));
  assert.deepEqual(saved.map(({ snapshot }) => snapshot), posts.map(({ snapshot }) => snapshot));
  assert.match(saved[0].text, /Qty:<\/b> 1 \(було 2/);
  assert.match(saved[1].text, /Qty:<\/b> 1 \(було 2/);
  assert.match(saved[1].text, /Total:<\/b> 200 грн/);
});

for (const nameOnly of [false, true]) {
  test(`structured commands ${nameOnly ? "allow a name correction with stable IDs" : "refuse a replacement for an unresolved original"} after removal`, async () => {
    const order = await makeOrder();
    const [first, second] = order.items;
    const original = nameOnly ? first : { ...first, compositeId: null, odId: 2147483646 };
    const items = [original, second];
    await f.orders().where("id", order.id).update({ order: JSON.stringify(items) });
    const [post] = render(items);
    const thread = ++sequence;
    await registerOrderPosts(strapi, order.id, [post]);
    await recordThread(strapi, { channelMessageId: post.messageId, threadMessageId: thread });
    assert.equal(await handle(thread, "➖ 2 x1"), "items");
    const [target, remaining] = await f.storedItems(order);
    const replacement = nameOnly ? { ...target, name: "Renamed coal" } : { ...second, position: 1 };
    await f.orders().where("id", order.id).update({ order: JSON.stringify([replacement, remaining]) });
    const prior = await f.stock(second.compositeId);
    assert.equal(await handle(thread, nameOnly ? "📦 20450000009401: 1" : "📦 20450000009402: 1"), nameOnly ? "tracking" : "rejected");
    assert.equal(await handle(thread, "➖ 1 x1"), nameOnly ? "items" : "rejected");
    assert.deepEqual(await f.stock(second.compositeId), prior);
    assert.deepEqual(await f.stock(first.compositeId), nameOnly ? [5, 5, 5, 5] : [4, 4, 4, 4]);
    assert.equal((await f.storedItems(order))[0].quantity, nameOnly ? 1 : 2);
    assert.equal((await f.db("order_tracking_shipments").where({ order_id: order.id })).length, nameOnly ? 1 : 0);
  });
}
