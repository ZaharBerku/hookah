import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { customerApp, digest } from "./support/customer.mjs";
import { createOrderFixtures } from "./order-fixtures.mjs";

let app;
let f;
before(async () => {
  process.env.ORDER_PORTAL_ENABLED = "true";
  process.env.CUSTOMER_ORDER_INDEX_SECRET = digest();
  app = await customerApp("customer_ownership");
  f = createOrderFixtures(app.strapi);
});
after(() => app?.stop());

test("same phone two owners", async () => {
  const { strapi, signup } = app;
  const { resolveCustomer } = await import("../src/customer-account/sessions.js");
  const a = await signup("buyer-a@example.test");
  const b = await signup("buyer-b@example.test");
  const first = await resolveCustomer(strapi, a);
  const second = await resolveCustomer(strapi, b);
  const { compositeId } = await f.catalog.coal();
  const phone = "+380 67 000 10 01";
  const guest = digest();
  const submit = async (account, sessionVersion) => {
    const checkout = {
      version: 2, name: "Buyer", lastName: "Example", phone, locale: "uk",
      deliveryType: "warehouse", city: "Test city", warehouses: "Branch A",
      items: [{ compositeId, quantity: 1 }], contactMode: "call", paymentMethod: "cod",
      expectedTotal: 100, otherRecipient: null, comment: null, telegramIntent: null,
    };
    const { prepareCheckout, submitOrder } = await import("../src/order-portal/submit.js");
    const { idempotencyKey } = await prepareCheckout(strapi, checkout, guest, account, sessionVersion);
    const result = await submitOrder(strapi, { ...checkout, idempotencyKey }, guest, account);
    assert.equal(result.ok, true);
    assert.equal(Object.hasOwn(result, "customerId"), false);
    const saved = await strapi.db.query("api::customer-order.customer-order").findOne({ where: { ref: result.ref } });
    assert.equal(saved.source, "checkout");
    assert.equal(saved.access, "manage");
    return saved.customerId;
  };
  const firstOwner = await submit(a, first.sessionVersion);
  const secondOwner = await submit(b, second.sessionVersion);
  assert.equal(firstOwner, first.customerId);
  assert.equal(secondOwner, second.customerId);
  assert.notEqual(firstOwner, secondOwner);
  assert.deepEqual(await f.stock(compositeId), [0, 0, 0, 0]);
});

test("guest retry after login never grants the new account access", async () => {
  const { strapi } = app;
  const { prepareCheckout, submitOrder } = await import("../src/order-portal/submit.js");
  const guest = digest();
  const checkout = {
    version: 2, name: "Buyer", lastName: "Example", phone: "+380 67 000 11 01", locale: "uk",
    deliveryType: "warehouse", city: "City", warehouses: "Branch A",
    items: [{ compositeId: (await f.catalog.coal()).compositeId, quantity: 1 }],
    contactMode: "call", paymentMethod: "cod", expectedTotal: 100,
  };
  const { idempotencyKey } = await prepareCheckout(strapi, checkout, guest);
  const saved = await submitOrder(strapi, { ...checkout, idempotencyKey }, guest);
  const user = await app.signup("guest@example.test");
  const retry = await submitOrder(strapi, { ...checkout, idempotencyKey }, guest, user);
  assert.deepEqual(retry.receipt, saved.receipt);
  assert.equal(retry.ref, saved.ref);
  assert.equal(retry.replayed, true);
  await assert.rejects(submitOrder(strapi, { ...checkout, idempotencyKey }, digest(), user), /ORDER_ACCESS/);
  const row = await strapi.db.query("api::customer-order.customer-order").findOne({ where: { ref: saved.ref } });
  assert.equal(row.customerId, null);
});

test("session lost after reserve requires the original account even on the same device", async () => {
  const { strapi } = app;
  const { prepareCheckout, submitOrder } = await import("../src/order-portal/submit.js");
  const guest = digest();
  const buyer = await app.customer("lost@example.test");
  const other = await app.signup("other@example.test");
  const body = {
    version: 2, name: "Buyer", lastName: "Example", phone: "+380 67 000 11 02", locale: "uk",
    deliveryType: "warehouse", city: "City", warehouses: "Branch A",
    items: [{ compositeId: (await f.catalog.coal()).compositeId, quantity: 1 }],
    contactMode: "call", paymentMethod: "cod", expectedTotal: 100,
  };
  const { idempotencyKey } = await prepareCheckout(strapi, body, guest, buyer.sessionDigest, buyer.sessionVersion);
  const submit = (session, device = guest, patch) => submitOrder(strapi, { ...body, idempotencyKey, ...patch }, device, session);
  const accepted = await submit(buyer.sessionDigest);
  await app.ok("logout", {}, { sessionDigest: buyer.sessionDigest });
  for (const session of [undefined, other, buyer.sessionDigest]) await assert.rejects(submit(session), /ORDER_ACCESS/);
  const again = await app.login("lost@example.test");
  const restored = await submit(again, digest());
  assert.equal(restored.ref, accepted.ref);
  assert.deepEqual(restored.receipt, accepted.receipt);
  await assert.rejects(submit(again, guest, { city: "Another" }), /ATTEMPT_CHANGED/);
});

test("only a reviewed fresh guest attempt may follow an expired account session", async () => {
  const { prepareCheckout, submitOrder } = await import("../src/order-portal/submit.js");
  const { strapi } = app;
  const buyer = await app.customer("expired@example.test");
  const guest = digest();
  const body = {
    version: 2, name: "Buyer", lastName: "Example", phone: "+380 67 000 11 03", locale: "uk",
    deliveryType: "warehouse", city: "City", warehouses: "Branch A",
    items: [{ compositeId: (await f.catalog.coal()).compositeId, quantity: 1 }],
    contactMode: "call", expectedTotal: 100,
  };
  const review = () => prepareCheckout(strapi, body, guest, buyer.sessionDigest, undefined, { asGuest: true });
  await assert.rejects(review(), /SESSION_CHANGED/);
  const { idempotencyKey } = await prepareCheckout(strapi, body, guest, buyer.sessionDigest, buyer.sessionVersion);
  await app.ok("logout", {}, { sessionDigest: buyer.sessionDigest });
  await assert.rejects(submitOrder(strapi, { ...body, idempotencyKey }, guest, buyer.sessionDigest), /SESSION_CHANGED/);
  await assert.rejects(prepareCheckout(strapi, body, guest, buyer.sessionDigest), /SESSION_CHANGED/);
  const fresh = await review();
  assert.notEqual(fresh.idempotencyKey, idempotencyKey);
  const result = await submitOrder(strapi, { ...body, idempotencyKey: fresh.idempotencyKey }, guest, buyer.sessionDigest);
  const index = await strapi.db.query("api::customer-order.customer-order").findOne({ where: { ref: result.ref } });
  assert.equal(index.customerId, null);
  assert.equal(index.source, "guest");
});
