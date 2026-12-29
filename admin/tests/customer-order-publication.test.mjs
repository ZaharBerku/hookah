import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { CANCELLED, PRODUCT_UID } from "./order-fixtures.mjs";
import { portalApp } from "./support/portal.mjs";
import { consent, priceFixture } from "./support/customer-pricing.mjs";
import { digest } from "./support/customer.mjs";
import { SKIP_REASON } from "./support/strapi.mjs";
import { readCatalogState, TABLE as CATALOG } from "../src/storefront/catalog-state.js";
import { TABLE as DELIVERIES } from "../src/storefront/delivery.js";
import { storefrontNotifierIdle } from "../src/storefront/refresh.js";

const secret = digest();
let app;
before(async () => {
  process.env.STOREFRONT_REVALIDATE_SECRET = secret;
  process.env.STOREFRONT_REVALIDATE_URL = "";
  app = await portalApp("order_publication");
});
after(() => app?.stop());

async function settledCatalog() {
  assert.equal(await app.strapi.db.settleTransactionHooks(5000), true);
  await storefrontNotifierIdle(app.strapi);
  return readCatalogState(app.strapi);
}

async function orderPublication(order) {
  const response = await fetch(app.url + "/api/storefront/order-publications", {
    method: "POST",
    headers: { authorization: "Bearer " + secret, "content-type": "application/json" },
    body: JSON.stringify({ order }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json();
}

function stockScope(skus, lists) {
  const products = skus.map(({ compositeId, odId }) => ({ compositeId, odId }));
  products.sort((a, b) => a.compositeId < b.compositeId ? -1 : 1);
  return { products, lists, stockLists: lists, stockProducts: skus.map((sku) => sku.odId).sort((a, b) => a - b) };
}

for (const [profile, total] of [["personal", 1402], ["guest", 1437]]) {
  test(`a deferred ${profile} promo sale publishes its listings once across recovery`, { skip: SKIP_REASON }, async () => {
    const { strapi, f } = app;
    const { buyer, coal, other, pod, promo, items, quoteFor } = await priceFixture(app);
    const cart = { items, promocode: promo };
    const draft = profile === "personal"
      ? await app.prepare({ ...cart, expectedTotal: undefined, ...consent(await quoteFor({ promocode: promo })) }, undefined, buyer)
      : await app.prepare({ ...cart, expectedTotal: total });
    const { epoch, revision } = await settledCatalog();
    const expected = stockScope([coal, other, pod], ["accessory", "coal", "pod"]);
    const gate = await f.db.transaction();
    let receipt;
    try {
      await gate(CATALOG).where({ id: 1 }).forUpdate().first();
      const saved = await draft.submit();
      assert.equal(saved.replayed, false);
      receipt = saved.receipt;
      assert.equal(receipt.value, total);
      const intents = await f.db(DELIVERIES).where({ order_id: receipt.transaction_id, revision: null });
      assert.equal(intents.length, 1);
      assert.deepEqual(JSON.parse(intents[0].scope), expected);
    } finally {
      await gate.rollback();
    }
    const publish = () => orderPublication(Number(receipt.transaction_id));
    const [first, second, recovered] = await Promise.all([publish(), publish(), draft.submit()]);
    assert.deepEqual(first, { epoch, revision: revision + 1, ...expected });
    assert.deepEqual(second, first);
    assert.equal(recovered.replayed, true);
    assert.deepEqual(recovered.receipt, receipt);
    assert.deepEqual(await f.stock(coal), Array(4).fill(18));
    assert.deepEqual(await f.stock(other), Array(4).fill(19));
    assert.deepEqual(await f.stock(pod), Array(4).fill(19));
    assert.equal((await readCatalogState(strapi)).revision, revision + 1);
    assert.deepEqual(await f.db(DELIVERIES).where({ order_id: receipt.transaction_id, revision: null }), []);
  });
}

test("catalog listings follow accepted changes once per SKU across two sale prices", async () => {
  const { f, strapi } = app;
  const { changeOrderItems } = await import("../src/api/order/utils/order-item-changes.js");
  const { readPricing } = await import("../src/customer-account/pricing-snapshot.js");
  const { coal, other, pod, items, buyer, quoteFor, token } = await priceFixture(app);
  const draft = await app.prepare({ items, expectedTotal: undefined, ...consent(await quoteFor()) }, undefined, buyer);
  const actor = { sessionDigest: draft.guest, customerSessionDigest: buyer.sessionDigest };
  const saved = await app.post("submit", { ...actor, checkout: draft.checkout }, token);
  assert.equal(saved.status, 200);
  const { receipt, ref } = saved.body;
  assert.equal(receipt.value, 1418);
  const id = Number(receipt.transaction_id);
  const { document_id: documentId } = await f.orderRow({ id });
  const snapshot = (revision) => readPricing(strapi, documentId, revision);
  const propose = (kind, lines, reason) => changeOrderItems(strapi, id, { kind, lines, reason });
  const accept = async ({ proposalId, revision }) => {
    const result = await app.post("action", {
      ...actor, command: {
        kind: "decideProposal", ref, sessionVersion: buyer.sessionVersion, proposalId, expectedRevision: revision, decision: "accept",
      },
    }, token);
    assert.equal(result.status, 200);
    assert.equal(result.body.outcome.accepted, true);
  };

  const { epoch, revision } = await settledCatalog();
  const all = stockScope([coal, other, pod], ["accessory", "coal", "pod"]);
  const reduced = stockScope([coal, pod], ["coal", "pod"]);
  const changed = stockScope([other], ["accessory"]);
  const check = async (delta, scope, stock, moved) => {
    assert.deepEqual(await orderPublication(id), { epoch, revision: revision + delta, ...scope });
    assert.deepEqual(await f.stock(other), Array(4).fill(stock));
    const delivery = await f.db(DELIVERIES).where({ epoch, revision: revision + delta }).first();
    assert.deepEqual(JSON.parse(delivery.scope), moved);
  };
  await check(0, all, 19, all);
  await f.products().where({ document_id: other.documentId }).update({ price: 550 });
  const extra = await propose("add", [{ compositeId: other.compositeId, odId: other.odId, quantity: 1 }]);
  await check(0, all, 19, all);
  await accept(extra.proposal);
  await accept(extra.proposal);
  await check(1, all, 18, changed);
  const lines = (await snapshot(2)).quote.lines.filter((line) => line.compositeId === other.compositeId);
  assert.deepEqual(lines.map((line) => line.unitKop), [45000, 49500]);
  const remove = lines.map(({ lineId }) => ({ position: lineId, quantity: 1 }));
  const pending = await propose("remove", remove, "client_refused");
  await check(1, all, 18, changed);
  await accept(pending.proposal);
  await check(2, reduced, 20, changed);
  assert.deepEqual((await draft.submit()).receipt, receipt);
  const restore = await propose("restore", remove.toReversed());
  await check(2, reduced, 20, changed);
  await accept(restore.proposal);
  await check(3, all, 18, changed);
  assert.equal((await snapshot(4)).quote.totalKop, 191300);
  await f.updateOrder({ documentId }, { orderStatus: CANCELLED });
  await check(4, all, 20, all);
  assert.deepEqual((await draft.submit()).receipt, receipt);
  await strapi.documents(PRODUCT_UID).unpublish({ documentId: other.documentId, locale: "*" });
  const state = await settledCatalog();
  assert.deepEqual(await orderPublication(id), { epoch, revision: state.revision });
});
