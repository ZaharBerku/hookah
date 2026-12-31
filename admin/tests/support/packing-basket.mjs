import { randomUUID } from "node:crypto";
import { ORDER_UID, SHIPPED } from "../order-fixtures.mjs";
import { readPricing } from "../../src/customer-account/pricing-snapshot.js";
import { consent, priceFixture } from "./customer-pricing.mjs";

export const portion = (lineId, quantity = 1) => ({ lineId, quantity });
export const pack = (parcelId, costKop, allocations, paidBy = "store") => ({ parcelId, costKop, allocations, paidBy });

export async function packingBasket(app, {
  floor = false, unknown = false, paymentMethod = "cod", usePromo = false, mixed = false, ordinaryStart = false,
} = {}) {
  const { f, strapi } = app;
  const fixture = await priceFixture(app);
  const { buyer, quoteFor, rule, coal, other, token } = fixture;
  await rule("at_cost", ordinaryStart ? [{ documentId: fixture.accessory.documentId, name: "accessory" }] : []);
  await f.products().where({ document_id: coal.documentId }).update({ purchase_price: 300 });
  await f.products().where({ document_id: other.documentId }).update({ purchase_price: 200 });
  const items = fixture.items.slice(0, mixed ? 3 : 2);
  if (ordinaryStart) items.pop();
  if (unknown) items.shift();
  if (floor) {
    const product = await f.createProduct({ name: "Low", ruName: "Low", price: 200, purchasePrice: 194.05, stock: 20 });
    await fixture.approve(product);
    await f.linkSupplier(product);
    items.splice(0, items.length, { compositeId: product.compositeId, quantity: 1 });
  }
  const promocode = usePromo ? fixture.promo : null;
  const quote = await quoteFor({ lines: items, promocode });
  const prepare = (price) => app.prepare({
    items, promocode, expectedTotal: undefined, ...consent(price), contactMode: "noCall", paymentMethod,
  }, undefined, buyer);
  const draft = await prepare(quote);
  const reserve = async () => {
    const { ref, receipt } = await draft.submit();
    const id = Number(receipt.transaction_id);
    const current = () => strapi.db.query(ORDER_UID).findOne({ where: { id } });
    const order = await current();
    const { documentId } = order;
    const snapshot = (revision) => readPricing(strapi, documentId, revision);
    const read = async () => (await app.post("query", {
      ref, sessionVersion: buyer.sessionVersion, kind: "detail", customerSessionDigest: buyer.sessionDigest,
    }, token)).body;
    const staff = (kind, expectedRevision, fields = {}) => app.staff("order-money", {
      documentId, kind, expectedRevision, ...(kind && { actionId: randomUUID() }), ...fields,
    });
    const record = (expectedRevision, parcels) => staff("recordPacking", expectedRevision, { parcels });
    const decide = (p, decision = "accept", actor = buyer) => app.post("action", {
      customerSessionDigest: actor.sessionDigest, command: {
        kind: "decideProposal", ref, sessionVersion: actor.sessionVersion, expectedRevision: p.revision,
        proposalId: p.proposalId, decision,
      },
    }, token);
    const a = quote.lines.find((line) => line.compositeId === coal.compositeId)?.lineId;
    const b = quote.lines.find((line) => line.compositeId === other.compositeId)?.lineId;
    const split = [pack("first", 2000, [portion(a)]), pack("second", 1500, [portion(a), portion(b)])];
    const one = (cost, payer) => [pack("first", cost, quote.lines.map(({ lineId, quantity }) => portion(lineId, quantity)), payer)];
    const ship = () => f.updateOrder(order, { orderStatus: SHIPPED });
    return { ...fixture, receipt, id, documentId, order, current, snapshot, ref, draft, read, staff, record, decide, split, one, ship };
  };
  return { ...fixture, items, quote, prepare, draft, reserve };
}
