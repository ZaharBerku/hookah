import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CATEGORY_UID, ORDER_UID, PRODUCT_UID } from "../order-fixtures.mjs";
import { SCOPES } from "./portal.mjs";

export async function priceFixture(app) {
  const { f, strapi } = app;
  const { resolveCustomer } = await import("../../src/customer-account/sessions.js");
  const { findProducts, setEligibility } = await import("../../src/customer-account/eligibility.js");
  const { setPriceRule, getPriceRule } = await import("../../src/customer-account/price-rules.js");
  strapi.config.set("customer-account.percentEnabled", true);
  strapi.config.set("customer-account.atCostEnabled", true);
  const manager = { strapi, staffId: 1, canRead: true, canPercent: true, canAtCost: true, canReviewProducts: true };
  const buyer = await app.account();
  const { customerId } = await resolveCustomer(strapi, buyer.sessionDigest);
  const rule = async (value, categories = []) => setPriceRule(manager, customerId, (await getPriceRule(strapi, customerId)).version, {
    email: buyer.email, mode: value === "at_cost" ? value : "percent", percent: value, scope: categories.length ? "categories" : "all", categories,
  });
  await rule(10);
  const approve = async ({ compositeId }, decision = "approved") => {
    const { products: [card] } = await findProducts(manager, { query: compositeId });
    await setEligibility(manager, { ...card, expectedVersion: card.version, decision });
  };
  const { coal: category, image } = await f.sharedRecords();
  const coal = await f.createProduct({ name: "Coal", ruName: "Coal", price: 399, discount: 5, purchasePrice: 300.25, stock: 20 });
  const accessory = await strapi.documents(CATEGORY_UID).findFirst({ filters: { name: "accessory" }, status: "published" }) ??
    await strapi.documents(CATEGORY_UID).create({ data: { name: "accessory" }, status: "published" });
  const data = () => ({
    name: "Other", price: 500, discount: "3", purchasePrice: 371.5, numberOf: 20, slug: "item-" + randomUUID().slice(0, 8),
    category: accessory.documentId, previewImage: image.id, product: [{ __component: "products.accessory" }],
  });
  const service = strapi.documents(PRODUCT_UID);
  const other = await service.create({ data: data(), status: "published", locale: "uk" });
  await service.update({ documentId: other.documentId, data: data(), status: "published", locale: "ru" });
  const pod = await f.createProduct({ name: "Device", ruName: "Device", category: "pod", price: 250, purchasePrice: 100, stock: 20 });
  await approve(coal);
  await approve(other);
  await f.linkSupplier(coal);
  const config = { minAmount: 1298, categories: [category.documentId] };
  const promo = (await f.createPromocode({ ...config, discount: 12 })).name;
  const cost = (await f.createPromocode({ ...config, usePurchasePrice: true })).name;
  const items = [coal, other, pod].map(({ compositeId }, i) => ({ compositeId, quantity: i === 0 ? 2 : 1 }));
  const token = await app.makeToken([...SCOPES, "api::customer.customer.quoteCart"]);
  const request = (extra, user = buyer) => app.request("quote", {
    sessionVersion: user.sessionVersion, lines: items, promocode: null, delivery: { deliveryType: "warehouse" }, ...extra,
  }, { sessionDigest: user.sessionDigest }, token);
  const quoteFor = async (...args) => {
    const { status, body, cache } = await request(...args);
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(cache, "private, no-store");
    return body;
  };
  return { buyer, customerId, coal, other, pod, category, accessory, promo, cost, items, approve, rule, request, quoteFor, token };
}

export const consent = (quote) => ({
  pricingVersion: 1, quoteId: quote.quoteId, expectedGoodsKop: quote.goodsKop,
  expectedTotalKop: quote.totalKop, packingState: quote.packingState,
});

export async function saleFixture(app, promo = false, paymentMethod = "cod") {
  const { changeOrderItems } = await import("../../src/api/order/utils/order-item-changes.js");
  const { readPricing } = await import("../../src/customer-account/pricing-snapshot.js");
  const fixture = await priceFixture(app);
  const { quoteFor, buyer, token } = fixture;
  const promocode = promo === "cost" ? fixture.cost : promo ? fixture.promo : null;
  const q = await quoteFor({ promocode });
  const draft = await app.prepare({ items: fixture.items, expectedTotal: undefined, ...consent(q), promocode, paymentMethod }, undefined, buyer);
  const { ref, receipt } = await draft.submit();
  const id = Number(receipt.transaction_id);
  const order = await app.strapi.db.query(ORDER_UID).findOne({ where: { id } });
  const snapshot = (revision) => readPricing(app.strapi, order.documentId, revision);
  const owner = { sessionDigest: draft.guest, customerSessionDigest: buyer.sessionDigest };
  const read = () => app.post("query", { ...owner, ref, kind: "detail", sessionVersion: buyer.sessionVersion }, token);
  const propose = (kind, lines, reason) => changeOrderItems(app.strapi, id, { kind, lines, reason });
  const decide = (p, decision = "accept", actor = buyer) => app.post("action", {
    ...owner, customerSessionDigest: actor.sessionDigest, command: {
      kind: "decideProposal", ref, sessionVersion: actor.sessionVersion, expectedRevision: p.revision,
      proposalId: p.proposalId, decision,
    },
  }, token);
  const accept = async (p) => {
    const result = await decide(p);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.outcome.accepted, true);
  };
  return { ...fixture, propose, decide, read, accept, q, order, snapshot, draft };
}
