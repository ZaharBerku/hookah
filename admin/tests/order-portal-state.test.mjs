import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { EVENT, INDEX, SCOPES, portalApp } from "./support/portal.mjs";
import { CONFIRMED, DONE, ORDER_UID, PROCESSING, SHIPPED } from "./order-fixtures.mjs";

let app;
before(async () => {
  process.env.STOREFRONT_REVALIDATE_SECRET = "test-storefront";
  app = await portalApp("portal_state");
});
after(() => app?.stop());

test("private state and versioned keys cannot be injected through the ordinary order service", async () => {
  const product = await app.f.catalog.coal();
  const items = [{ compositeId: product.compositeId, quantity: 1 }];
  const order = await app.f.createOrder(items, { checkoutVersion: 2, revision: 50, contactMode: "noCall" });
  const stored = await app.f.orderRow(order);
  assert.equal(stored.checkout_version, null);
  assert.equal(stored.revision, null);
  await assert.rejects(app.f.createOrder(items, { idempotencyKey: "v2.forged", requestHash: "v2.fake" }));
  assert.deepEqual(await app.f.stock(product), [1, 1, 1, 1]);
});

test("stale admin save cannot overwrite a newer edit or checkout metadata, with events on name and status", async () => {
  const { f, strapi } = app;
  const saved = await (await app.prepare()).submit();
  const row = await strapi.db.query(INDEX).findOne({ where: { ref: saved.ref } });
  const documentId = row.orderDocumentId;
  const read = () => strapi.documents(ORDER_UID).findOne({ documentId });
  const first = await read();
  const next = await f.updateOrder(first, { name: "Changed", revision: 501, checkoutVersion: 1, idempotencyKey: "other" });
  assert.equal(next.revision, 2);
  assert.equal(next.idempotencyKey, first.idempotencyKey);
  assert.equal(next.checkoutVersion, 2);
  await f.updateOrder(first, { orderStatus: CONFIRMED });
  assert.equal((await read()).revision, 3);
  const events = await strapi.db.query(EVENT).findMany({ where: { orderDocumentId: documentId }, orderBy: { id: "asc" } });
  assert.deepEqual(events.map((e) => e.revision), [1, 2, 3]);
  assert.equal(events[2].orderStatus, CONFIRMED);
  const ctx = { method: "PUT", params: { model: ORDER_UID }, state: { orderRevision: 1 },
    throw(status) { throw Object.assign(new Error("stale"), { status }); } };
  await assert.rejects(strapi.requestContext.run(ctx, () => f.updateOrder(first, { name: "Old" })), { status: 409 });
  assert.equal((await read()).name, "Changed");
});

test("native order layouts keep the buyer first and respect merchant customization", async () => {
  const { adminClient } = await import("./support/strapi.mjs");
  const { protectedFields } = await import("../src/order-portal/events.js");
  const { strapi, url } = app;
  const admin = await adminClient(strapi, url);
  const read = async () => (await admin("GET", "/content-manager/content-types/" + ORDER_UID + "/configuration")).body.data.contentType;
  const fresh = await read();
  const editable = (config) => config.layouts.edit.flat().map(({ name }) => name);
  assert.equal(fresh.settings.mainField, "name");
  assert.ok(fresh.layouts.list.includes("name"));
  assert.equal(editable(fresh)[0], "name");
  assert.deepEqual(editable(fresh).filter((field) => protectedFields.includes(field)), []);
  for (const field of ["idempotencyKey", "requestHash", "stockReserved", "notifiedAt", "statusChangedAt"]) {
    assert.equal(fresh.metadatas[field].edit.editable, false, field);
  }
  const service = strapi.plugin("content-manager").service("content-types");
  const list = ["id", "phoneNumber", "name", "orderStatus"];
  const edit = [[{ name: "phoneNumber", size: 6 }, { name: "name", size: 6 }]];
  const metadatas = Object.fromEntries(Object.entries(fresh.metadatas).filter(([key]) => !protectedFields.includes(key)));
  metadatas.stockReserved.edit.editable = true;
  await service.updateConfiguration({ uid: ORDER_UID }, {
    settings: { ...fresh.settings, mainField: "phoneNumber" }, layouts: { list, edit }, metadatas,
  });
  await service.syncConfigurations();
  const custom = await read();
  assert.equal(custom.metadatas.stockReserved.edit.editable, false);
  assert.equal(custom.settings.mainField, "phoneNumber");
  assert.deepEqual(custom.layouts.list, list);
  assert.deepEqual(editable(custom), ["phoneNumber", "name"]);
});

test("the native Strapi editor submits the loaded revision for contact and status edits", async () => {
  const { adminClient } = await import("./support/strapi.mjs");
  const { loadNativeFormTransforms } = await import("./support/admin-form.mjs");
  const { orderPatch } = await import("../src/admin/order-form.mjs");
  const { transformDocument, handleInvisibleAttributes } = loadNativeFormTransforms();
  const { strapi, url } = app;
  const saved = await (await app.prepare()).submit();
  const record = await strapi.db.query(INDEX).findOne({ where: { ref: saved.ref } });
  const admin = await adminClient(strapi, url);
  const init = (await admin("GET", "/content-manager/init")).body.data;
  const schema = init.contentTypes.find((entry) => entry.uid === ORDER_UID);
  const components = Object.fromEntries(init.components.map((entry) => [entry.uid, entry]));
  const path = "/content-manager/collection-types/" + ORDER_UID + "/" + record.orderDocumentId;
  const open = async () => {
    const document = (await admin("GET", path)).body.data;
    const initialValues = transformDocument(schema, components)(document);
    assert.equal(initialValues.revision, undefined);
    assert.equal(initialValues.checkoutVersion, undefined);
    return (changes) => orderPatch(initialValues,
      handleInvisibleAttributes({ ...initialValues, ...changes }, { schema, components, initialValues }).data, document);
  };
  const first = await open();
  const stale = await open();
  assert.deepEqual(first({ name: "Edited" }), { name: "Edited", orderRevision: 1 });
  assert.equal((await admin("PUT", path, first({ name: "Edited" }))).status, 200);
  assert.equal((await admin("PUT", path, stale({ name: "Old" }))).status, 409);
  const next = await open();
  const status = next({ orderStatus: CONFIRMED });
  assert.equal(status.orderRevision, 2);
  assert.equal((await admin("PUT", path, status)).status, 200);
  assert.equal((await admin("PUT", path, next({ name: "Old" }))).status, 409);
  const actual = (await admin("GET", path)).body.data;
  assert.equal(actual.name, "Edited");
  assert.equal(actual.orderStatus, CONFIRMED);
  assert.equal(actual.revision, 3);
});

const post = (path, body, headers) => fetch(app.url + "/api/" + path, {
  method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
});

test("staff Telegram HTTP commands confirm and pay once, retaining portal orders in active pages", async (t) => {
  const { readFileSync } = await import("node:fs");
  const { fakeClient } = await import("./support/telegram-client.mjs");
  const { registerOrderPosts } = await import("../src/order-telegram/posts.js");
  const { startActiveIndex, stopActiveIndex } = await import("../src/order-telegram/active-scheduler.js");
  const { resetOrderTelegramHandler } = await import("../src/order-telegram/webhook.js");
  const { strapi, f } = app;
  const saved = await (await app.prepare()).submit();
  const id = Number(saved.receipt.transaction_id);
  const row = await f.orderRow({ id });
  const config = {
    activeIndex: true, botToken: "test-token", webhookSecret: "test-secret", channelId: "-1001000000001",
    groupId: "-1001000000002", publicUrl: "https://admin.example.test", timeoutMs: 1000,
  };
  strapi.config.set("order-telegram", config);
  const client = fakeClient();
  strapi.orderTelegramClient = client;
  resetOrderTelegramHandler(strapi);
  const fixture = (name) => JSON.parse(readFileSync(new URL("./fixtures/order-telegram/" + name + ".json", import.meta.url)));
  const send = async (update) => {
    const response = await post("order-telegram/webhook", update, { "x-telegram-bot-api-secret-token": config.webhookSecret });
    assert.equal(response.status, 200);
    await strapi.db.settleTransactionHooks();
  };
  try {
    const legacy = await f.createOrder([{ compositeId: (await f.catalog.coal()).compositeId, quantity: 1 }]);
    let seq = 7000;
    const thread = async (orderId) => {
      const copy = fixture("automatic-copy");
      copy.update_id = ++seq;
      copy.message.message_id = ++seq;
      copy.message.forward_origin.message_id = ++seq;
      await registerOrderPosts(strapi, orderId, [{ messageId: seq, text: "🔄 " + PROCESSING + "\n👤 Buyer" }]);
      await send(copy);
      return copy.message.message_id;
    };
    const command = (threadId, text) => {
      const message = fixture("admin-comment");
      message.update_id = ++seq;
      Object.assign(message.message, { message_id: ++seq, message_thread_id: threadId, text });
      return message;
    };
    const oldThread = await thread(legacy.id);
    const newThread = await thread(id);
    const index = startActiveIndex(strapi, { debounceMs: 5, pause: async () => {} });
    await index.tick();
    const pages = () => client.calls.filter(({ method, params }) =>
      method === "editMessageText" && params.text.includes("№" + legacy.id + "</a>"));
    assert.ok(pages().at(-1).params.text.includes("№" + id + "</a>"));
    await send(command(oldThread, "👌"));
    await t.waitFor(() => assert.ok(pages().length >= 2));
    assert.ok(pages().at(-1).params.text.includes("№" + id + "</a>"));
    await send(command(newThread, "👌"));
    const payment = command(newThread, "💳");
    await send(payment);
    await send(payment);
    const updated = await f.orderRow({ id });
    assert.equal(updated.status, CONFIRMED);
    assert.equal(updated.paid, true);
    assert.equal(updated.revision, 3);
    assert.equal(updated.stock_reserved, true);
    const events = await strapi.db.query(EVENT).findMany({ where: { orderDocumentId: row.document_id }, orderBy: { id: "asc" } });
    assert.deepEqual(events.map((event) => event.kind), ["created", "status", "payment"]);
  } finally {
    await stopActiveIndex(strapi);
    resetOrderTelegramHandler(strapi);
    delete strapi.orderTelegramClient;
    strapi.config.set("order-telegram", {});
  }
});

test("the normal create path indexes accepted legacy orders without granting an owner", async () => {
  const { f, strapi } = app;
  const { compositeId } = await f.catalog.coal();
  const saved = await f.createOrder([{ compositeId, quantity: 1 }], { phoneNumber: "+380 96 123 45 67" });
  const row = await strapi.db.query(INDEX).findOne({ where: { orderDocumentId: saved.documentId } });
  assert.equal(row?.source, "archive");
  assert.equal(row.matchState, "exact");
  assert.equal(row.customerId, null);
  assert.equal(row.access, "none");
});

test("carrier HTTP updates perform a verified transition on a portal order", async () => {
  const { startTracking, stopTracking } = await import("../src/order-tracking/scheduler.js");
  const { statusStamp, TRACKING, SHIPMENTS } = await import("../src/order-tracking/store.js");
  const { f, strapi } = app;
  const ttn = "20500000050100";
  const secret = "trackedTest12345".repeat(2);
  const attempt = await app.prepare({ phone: "+380 50 000 00 00" });
  const saved = await attempt.submit();
  const id = Number(saved.receipt.transaction_id);
  const at = Date.parse("2026-12-20T12:00:00Z");
  await f.orders().where({ id }).update({ created_at: new Date("2026-12-18T09:00:00Z") });
  await f.db(TRACKING).insert({ order_id: id, total: 1, version: 1, status_stamp: statusStamp({ orderStatus: PROCESSING }) });
  await f.db(SHIPMENTS).insert({ order_id: id, slot: 1, ttn });
  strapi.config.set("order-tracking", { mode: "live", verified: true, apiKey: "test-key", webhookSecret: secret });
  strapi.config.set("order-telegram", { publicUrl: "https://shop.example.test" });
  let code = 1;
  const fetchImpl = async (url) => url.startsWith("https://api.novapost.com/") ? new Response(null, { status: 503 })
    : Response.json({ success: true, data: [{
      Number: ttn, StatusCode: code, OwnerDocumentType: "", LastCreatedOnTheBasisDocumentType: "",
      DateCreated: "18-12-2026 13:00:00", PhoneRecipient: "380500000000",
      RecipientDateTime: code === 9 ? "20.12.2026 12:00:00" : "",
    }] });
  try {
    const scheduler = startTracking(strapi, { now: () => at, fetchImpl });
    await scheduler.tick();
    assert.equal((await f.orderRow({ id })).status, PROCESSING);
    for (const [next, status] of [[5, SHIPPED], [9, DONE]]) {
      code = next;
      assert.equal((await post("order-tracking/webhook", { number: ttn }, { "x-np-key": secret })).status, 200);
      await scheduler.tick();
      assert.equal((await f.orderRow({ id })).status, status);
    }
    const row = await f.orderRow({ id });
    assert.equal(row.revision, 3);
    await f.updateOrder({ documentId: row.document_id }, { orderStatus: CONFIRMED });
    const changes = await strapi.db.query(EVENT).findMany({
      where: { orderDocumentId: row.document_id, kind: "status" }, orderBy: { revision: "asc" },
    });
    assert.deepEqual(changes.map(({ actor }) => actor), ["carrier", "carrier", "admin"]);
    const detail = await app.post("query", {
      kind: "detail", ref: saved.ref, sessionDigest: attempt.guest,
    }, await app.makeToken(SCOPES));
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.body.timeline.map(({ status, source }) => [status, source]),
      [[PROCESSING, "guest"], [SHIPPED, "carrier"], [DONE, "carrier"], [CONFIRMED, "admin"]]);
  } finally {
    await stopTracking(strapi);
    strapi.config.set("order-tracking", {});
    strapi.config.set("order-telegram", {});
  }
});

test("the storefront review HTTP route recognizes a completed portal purchase without exposing it", async () => {
  const { f } = app;
  const product = await f.catalog.coal();
  const { submit, checkout } = await app.prepare({ items: [{ compositeId: product.compositeId, quantity: 1 }] });
  const saved = await submit();
  const row = await f.orderRow({ id: saved.receipt.transaction_id });
  await f.updateOrder({ documentId: row.document_id }, { orderStatus: DONE });
  const body = { odId: product.odId, firstName: "Buyer", lastName: "Example", phone: checkout.phone, rating: 5 };
  const response = await post("storefront/reviews", body, { authorization: "Bearer test-storefront" });
  assert.equal(response.status, 201);
  const { review } = await response.json();
  assert.equal(review.rating, 5);
  assert.equal(review.order, undefined);
  assert.equal(review.phone, undefined);
});

test("early Telegram approval is recovered on registration in both notification protocols", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { load, SRC } = await import("./support/storefront-modules.mjs");
  const { buildStoredOrderPosts } = load(join(SRC, "lib/orderNotifier.ts"));
  const { fakeClient } = await import("./support/telegram-client.mjs");
  const { resetOrderTelegramHandler } = await import("../src/order-telegram/webhook.js");
  const { strapi, f } = app;
  const config = {
    botToken: "test-token", webhookSecret: "test-secret", channelId: "-1001000000001",
    groupId: "-1001000000002", publicUrl: "https://admin.example.test", timeoutMs: 1000,
  };
  const bearer = await app.makeToken(["api::order.order.claimNotification", "api::order.order.markNotified"]);
  const client = fakeClient();
  const fixture = (name) => JSON.parse(readFileSync(new URL("./fixtures/order-telegram/" + name + ".json", import.meta.url)));
  const send = async (update) => {
    const response = await post("order-telegram/webhook", update, { "x-telegram-bot-api-secret-token": config.webhookSecret });
    assert.equal(response.status, 200);
    await strapi.db.settleTransactionHooks();
  };
  let seq = 86100;
  try {
    strapi.config.set("order-telegram", config);
    strapi.orderTelegramClient = client;
    resetOrderTelegramHandler(strapi);
    for (const [portal, multi] of [[false, false], [true, false], [true, true]]) {
      const product = await f.catalog.coal(6);
      const items = [{ compositeId: product.compositeId, quantity: 1 }];
      for (let i = 0; multi && i < 15; i++) {
        const line = await f.createProduct({ name: "Item " + i + " " + "ж".repeat(230), stock: 10 });
        items.push({ compositeId: line.compositeId, quantity: 1 });
      }
      const attempt = portal && await app.prepare({ items, expectedTotal: 100 * items.length });
      const saved = attempt && await attempt.submit();
      const id = portal ? Number(saved.receipt.transaction_id) : (await f.createOrder(items, {
        lastName: "Buyer", phoneNumber: "+380500000000", address: "City", department: "Branch 1",
      })).id;
      const order = await strapi.db.query(ORDER_UID).findOne({ where: { id } });
      const staff = async (path, body) => {
        const result = await post("orders/" + id + "/" + path, body, { authorization: "Bearer " + bearer });
        assert.equal(result.status, 200);
        return (await result.json()).data;
      };
      const parts = buildStoredOrderPosts(order, id);
      if (multi) assert.ok(parts.length > 1);
      const delivery = { version: 1, owner: "local-approval-test" };
      const claim = await staff("claim-notification", multi ? { delivery: { ...delivery, parts } } : {});
      const messageId = ++seq;
      const copy = fixture("automatic-copy");
      copy.update_id = ++seq;
      copy.message.message_id = ++seq;
      copy.message.forward_origin.message_id = messageId;
      await send(copy);
      const command = fixture("admin-comment");
      command.update_id = ++seq;
      Object.assign(command.message, { message_id: ++seq, message_thread_id: copy.message.message_id, text: "👌" });
      await send(command);
      assert.equal((await f.orderRow({ id })).status, PROCESSING);
      if (multi) {
        let step = claim.delivery;
        for (let i = 0; i < parts.length; i++) {
          const result = await staff("claim-notification", { delivery: {
            ...delivery, id: step.id, part: step.part, outcome: "sent", messageId: i ? ++seq : messageId,
            ...(i + 1 < parts.length && { more: true }),
          } });
          step = result.delivery;
        }
      } else {
        await staff("mark-notified", { posts: [{ ...parts[0], messageId }] });
      }
      await strapi.db.settleTransactionHooks();
      assert.equal((await f.orderRow({ id })).status, CONFIRMED);
      await send(command);
      const events = await strapi.db.query(EVENT).findMany({ where: { orderDocumentId: order.documentId, kind: "status" } });
      assert.deepEqual(events.map((event) => event.actor), portal ? ["command"] : []);
      if (portal) {
        const detail = await app.post("query", {
          kind: "detail", ref: saved.ref, sessionDigest: attempt.guest,
        }, await app.makeToken(SCOPES));
        assert.equal(detail.status, 200);
        assert.deepEqual(detail.body.timeline.map(({ status, source }) => [status, source]),
          [[PROCESSING, "guest"], [CONFIRMED, "command"]]);
      }
      assert.ok((await f.stock(product)).every((n) => n === 5));
      assert.equal(client.calls.some(({ params }) =>
        params.reply_parameters?.message_id === command.message.message_id && /Не вдалося/.test(params.text)), false);
    }
  } finally {
    resetOrderTelegramHandler(strapi);
    delete strapi.orderTelegramClient;
    strapi.config.set("order-telegram", {});
  }
});
