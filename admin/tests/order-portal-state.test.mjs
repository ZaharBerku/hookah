import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { EVENT, INDEX, portalApp } from "./support/portal.mjs";
import { CONFIRMED, ORDER_UID } from "./order-fixtures.mjs";

let app;
before(async () => { app = await portalApp("portal_state"); });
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

test("the native Strapi editor submits a version even on a name-only change", async () => {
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
  const raw = await admin("GET", path);
  const initialValues = transformDocument(schema, components)(raw.body.data);
  const patch = (name) => orderPatch(initialValues,
    handleInvisibleAttributes({ ...initialValues, name }, { schema, components, initialValues }).data);
  assert.deepEqual(patch("Edited"), { name: "Edited", orderRevision: 1 });
  assert.equal((await admin("PUT", path, patch("Edited"))).status, 200);
  assert.equal((await admin("PUT", path, patch("Old"))).status, 409);
  assert.equal((await admin("GET", path)).body.data.name, "Edited");
});

test("staff Telegram confirmation and payment update the same order and event stream once", async () => {
  const { readFileSync } = await import("node:fs");
  const { fakeClient } = await import("./support/telegram-client.mjs");
  const { registerOrderPosts } = await import("../src/order-telegram/posts.js");
  const { createUpdateHandler } = await import("../src/order-telegram/handler.js");
  const { strapi, f } = app;
  const saved = await (await app.prepare()).submit();
  const id = Number(saved.receipt.transaction_id);
  const row = await f.orderRow({ id });
  const config = {
    botToken: "test-token", webhookSecret: "test-secret", channelId: "-1001000000001",
    groupId: "-1001000000002", publicUrl: "http://127.0.0.1:1", timeoutMs: 1000,
  };
  strapi.config.set("order-telegram", config);
  const client = fakeClient();
  strapi.orderTelegramClient = client;
  const { readOrderTelegramConfig } = await import("../src/order-telegram/settings.js");
  const handler = createUpdateHandler(strapi, { config: readOrderTelegramConfig(strapi), client });
  const fixture = (name) => JSON.parse(readFileSync(new URL("./fixtures/order-telegram/" + name + ".json", import.meta.url)));
  const send = async (update) => {
    const outcome = await handler.handle(update);
    await strapi.db.settleTransactionHooks();
    return outcome;
  };
  try {
    const copy = fixture("automatic-copy");
    await registerOrderPosts(strapi, id, [{ messageId: copy.message.forward_origin.message_id, text: "🔄 " + row.status + "\n👤 Buyer" }]);
    assert.equal(await send(copy), "thread");
    const message = fixture("admin-comment");
    message.message.message_thread_id = copy.message.message_id;
    message.message.text = "👌";
    assert.equal(await send(message), "changed");
    message.update_id++;
    message.message.message_id++;
    message.message.text = "💳";
    assert.equal(await send(message), "payment");
    assert.equal(await send(message), "duplicate");
    const updated = await f.orderRow({ id });
    assert.equal(updated.status, CONFIRMED);
    assert.equal(updated.paid, true);
    assert.equal(updated.revision, 3);
    assert.equal(updated.stock_reserved, true);
    const events = await strapi.db.query(EVENT).findMany({ where: { orderDocumentId: row.document_id }, orderBy: { id: "asc" } });
    assert.deepEqual(events.map((event) => event.kind), ["created", "status", "payment"]);
  } finally {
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
