import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { AUDIT, claimsApp } from "./support/claims.mjs";
import { CATEGORY_UID, PRODUCT_UID } from "./order-fixtures.mjs";

let app;
before(async () => { app = await claimsApp("customer_eligibility"); });
after(() => app?.stop());
const all = { mode: "percent", percent: 9, scope: "all", categories: [], version: 1 };
const locales = ["uk", "ru"];
const documents = () => app.strapi.documents(PRODUCT_UID);
const allowed = async ({ documentId }, rule = all) => {
  const { isEligible, readEligibility } = await import("../src/customer-account/eligibility.js");
  const { product, eligibility } = await readEligibility(app.strapi, documentId);
  return isEligible(product, rule, eligibility);
};
const search = async ({ compositeId }) => {
  const { products } = await app.staff("eligibility", { query: compositeId });
  assert.equal(products.length, 1);
  return products[0];
};
const command = ({ productDocumentId, version, reviewKey }, decision = "approved") =>
  ({ productDocumentId, expectedVersion: version, reviewKey, decision });
const approve = async (sku) => app.staff("set-eligibility", command(await search(sku)));
const model = async () => {
  const service = app.strapi.documents("api::accessory.accessory");
  const { documentId } = await service.create({ data: { name: "Model" }, status: "published", locale: "uk" });
  await service.update({ documentId, data: { name: "Model" }, status: "published", locale: "ru" });
  return documentId;
};
const component = (accessory) => [{ __component: "products.accessory", accessory }];
const accessory = async (category, target, current = false) => {
  const { image } = await app.f.sharedRecords();
  const data = (locale) => ({
    name: "Variant " + locale, slug: randomUUID(), numberOf: 12, price: 600, purchasePrice: 357.83,
    category, previewImage: image.id, product: component(target),
    ...(current && { currentProduct: { accessory: target } }),
  });
  const sku = await documents().create({ data: data("uk"), status: "published", locale: "uk" });
  await documents().update({ documentId: sku.documentId, data: data("ru"), status: "published", locale: "ru" });
  return sku;
};

test("restricted SKU and unreviewed items never qualify by category or a client assertion", async () => {
  const sku = await app.f.catalog.coal();
  const entry = await search(sku);
  assert.equal(entry.eligible, false);
  assert.equal(await allowed(sku), false);
  const restricted = await app.staff("set-eligibility", command(entry, "restricted"));
  assert.equal(restricted.eligible, false);
  assert.equal(await allowed(sku), false);
  assert.equal((await app.admin("set-eligibility", command(entry))).status, 409);
  const pod = await app.f.createProduct({ name: "Device", ruName: "Device", category: "pod" });
  const unknown = await app.f.createProduct({ name: "Missing", ruName: "Missing", category: null });
  for (const item of [pod, unknown, await app.f.catalog.bamboo(), await app.f.catalog.ukOnly()]) {
    const data = await search(item);
    assert.equal(data.canApprove, false);
    assert.equal((await app.admin("set-eligibility", { ...command(data), canApprove: true })).status, 400);
    assert.equal(await allowed(item), false);
  }
});

test("product decision is versioned, private and limited to the exact reviewed item", async () => {
  const sku = await app.f.catalog.coal();
  const entry = await search(sku);
  const outcomes = await Promise.all([1, 2].map(() => app.admin("set-eligibility", command(entry))));
  assert.deepEqual(outcomes.map((x) => x.status).sort(), [200, 409]);
  const saved = outcomes.find((x) => x.status === 200).body.data;
  assert.equal(saved.eligible, true);
  assert.doesNotMatch(JSON.stringify(saved), /purchasePrice|supplier|margin/);
  const audit = await app.strapi.db.query(AUDIT).findMany({ where: { productDocumentId: sku.documentId } });
  assert.equal(audit.length, 1);
  assert.ok(audit[0].staffId && audit[0].createdAt);
  assert.equal(audit[0].next.version, 1);
  assert.equal(await allowed(sku), true);
  assert.equal(await allowed(sku, { ...all, mode: "at_cost", percent: 0 }), true);
  assert.equal(await allowed(sku, { ...all, mode: "off", percent: 0 }), false);
  assert.equal(await allowed(sku, { ...all, scope: "categories" }), false);
  assert.equal(await allowed(await app.f.catalog.coal()), false);
  await documents().unpublish({ documentId: sku.documentId, locale: "*" });
  const { products } = await app.staff("eligibility", { reviewed: true });
  const stale = products.find((p) => p.productDocumentId === sku.documentId);
  assert.equal(stale.canApprove, false);
  assert.equal(stale.eligible, false);
  const revoked = await app.staff("set-eligibility", command(stale, "revoked"));
  assert.equal(revoked.decision, "revoked");
  const history = await app.strapi.db.query(AUDIT).findMany({
    where: { productDocumentId: sku.documentId }, orderBy: { id: "asc" },
  });
  assert.deepEqual(history[1].previous, history[0].next);
  assert.equal(history[1].next.version, 2);
  assert.equal(await allowed(sku), false);
});

test("published model and category identity survive drafts but never transfer to siblings or replacements", async () => {
  const categories = app.strapi.documents(CATEGORY_UID);
  const { documentId } = await categories.create({ data: { name: "accessory" }, status: "published" });
  const original = await model();
  const replacement = await model();
  const sku = await accessory(documentId, original);
  const other = await accessory(documentId, original);
  const rule = { ...all, scope: "categories", categories: [{ documentId, name: "accessory" }] };
  const approved = await approve(sku);
  assert.equal(approved.modelDocumentId, original);
  assert.equal(approved.nameRu, "Variant ru");
  assert.equal(await allowed(sku, rule), true);
  assert.equal(await allowed(other, rule), false);
  const id = sku.documentId;
  await documents().update({ documentId: id, locale: "uk", data: { product: component(replacement) } });
  assert.equal(await allowed(sku, rule), true);
  await documents().publish({ documentId: id, locale: "uk" });
  assert.equal(await allowed(sku, rule), false);
  assert.equal((await search(sku)).canApprove, false);
  await documents().update({ documentId: id, locale: "ru", status: "published", data: { product: component(replacement) } });
  assert.equal(await allowed(sku), false);
  assert.equal((await search(sku)).modelDocumentId, replacement);
  assert.equal((await app.admin("set-eligibility", command(approved))).status, 409);
  await approve(sku);
  assert.equal(await allowed(sku, rule), true);
  await categories.update({ documentId, data: { name: "retired" } });
  assert.equal(await allowed(sku, rule), true);
  await categories.publish({ documentId });
  assert.equal(await allowed(sku), false);
  const next = await categories.create({ data: { name: "accessory" }, status: "published" });
  for (const locale of locales) {
    await documents().update({ documentId: id, locale, status: "published", data: { category: next.documentId } });
    assert.equal(await allowed(sku), false);
    if (locale === "uk") assert.equal((await search(sku)).canApprove, false);
  }
  await approve(sku);
  assert.equal(await allowed(sku), true);
  assert.equal(await allowed(sku, rule), false);
});

test("both model references must agree after a change to the product component alone", async () => {
  const { documentId } = await app.strapi.documents(CATEGORY_UID).findFirst({ filters: { name: "accessory" }, status: "published" }) ??
    await app.strapi.documents(CATEGORY_UID).create({ data: { name: "accessory" }, status: "published" });
  const sku = await accessory(documentId, await model(), true);
  await approve(sku);
  assert.equal(await allowed(sku), true);
  const replacement = await model();
  for (const locale of locales) {
    await documents().update({ documentId: sku.documentId, locale, status: "published", data: { product: component(replacement) } });
  }
  assert.equal(await allowed(sku), false);
  assert.equal((await search(sku)).canApprove, false);
  for (const locale of locales) {
    await documents().update({ documentId: sku.documentId, locale, status: "published", data: { currentProduct: { accessory: replacement } } });
  }
  assert.equal(await allowed(sku), false);
  await approve(sku);
  assert.equal(await allowed(sku), true);
});

test("eligibility reads every variant component allowed by the product schema", () => {
  assert.deepEqual(app.strapi.contentType(PRODUCT_UID).attributes.additionalInfo.components, ["additional.color"]);
});

test("pending first model link in a draft does not change the reviewed publication", async () => {
  const sku = await app.f.catalog.coal();
  await approve(sku);
  const coals = app.strapi.documents("api::coal.coal");
  const { documentId } = await coals.create({ data: { name: "New coal" }, status: "published", locale: "uk" });
  const data = { product: [{ __component: "products.coal", coal: documentId }] };
  await documents().update({ documentId: sku.documentId, locale: "uk", data });
  assert.equal(await allowed(sku), true);
  await documents().publish({ documentId: sku.documentId, locale: "uk" });
  assert.equal(await allowed(sku), false);
});

test("a different published color needs review even on the same product document", async () => {
  const sku = await app.f.catalog.coal();
  const colors = app.strapi.documents("api::color.color");
  const first = await colors.create({ data: { name: "Blue", slug: "blue" }, status: "published" });
  const second = await colors.create({ data: { name: "Red", slug: "red" }, status: "published" });
  const setColor = (locale, color) => documents().update({
    documentId: sku.documentId, locale, status: "published",
    data: { additionalInfo: [{ __component: "additional.color", colors: [color.documentId] }] },
  });
  for (const locale of locales) await setColor(locale, first);
  const entry = await approve(sku);
  assert.equal(await allowed(sku), true);
  await setColor("uk", second);
  assert.equal(await allowed(sku), false);
  assert.equal((await search(sku)).canApprove, false);
  await setColor("ru", second);
  assert.equal(await allowed(sku), false);
  assert.equal((await app.admin("set-eligibility", command(entry))).status, 409);
  await approve(sku);
  assert.equal(await allowed(sku), true);
});

test("review and a configured personal rule do not change ordinary orders, existing promotions or stock", async () => {
  const { coal } = await app.f.sharedRecords();
  const sku = await app.f.createProduct({
    name: "Unchanged price", ruName: "Unchanged price", price: 399, purchasePrice: 300.25, discount: 5, stock: 9,
  });
  const items = [{ compositeId: sku.compositeId, quantity: 1 }];
  const code = await app.f.createPromocode({ name: "NORMAL12", discount: 12, categories: [coal.documentId] });
  const buyer = await app.account();
  const { customers: [{ customerId }] } = await app.staff("search", { query: buyer.email });
  await approve(sku);
  await app.staff("set-price-rule", {
    customerId, email: buyer.email, mode: "at_cost", expectedVersion: 0, scope: "all", percent: 0, categories: [],
  });
  assert.deepEqual(await app.f.stock(sku), [9, 9, 9, 9]);
  const regular = await app.prepare({ items, expectedTotal: 379 }, undefined, buyer);
  const guest = await app.prepare({ items, promocode: code.name, expectedTotal: 351 });
  assert.equal((await regular.submit()).receipt.value, 379);
  assert.equal((await guest.submit()).receipt.value, 351);
  assert.deepEqual(await app.f.stock(sku), [7, 7, 7, 7]);
  assert.equal(await allowed(sku), true);
});

test("an ambiguous composite ID in the same transaction excludes both products", async () => {
  const item = await app.f.catalog.coal();
  const other = await app.f.catalog.coal();
  await approve(item);
  const { strapi, f } = app;
  await strapi.db.transaction(async ({ trx }) => {
    await f.products().transacting(trx).where({ document_id: other.documentId }).update({ composite_id: item.compositeId });
    assert.equal(await allowed(item), false);
    assert.equal(await allowed(other), false);
    await f.products().transacting(trx).where({ document_id: other.documentId }).update({ composite_id: other.compositeId });
  });
  assert.equal(await allowed(item), true);
});

test("maximum price exceptions are visible only to authorized reviewers and never expose amounts", async () => {
  const { findProducts } = await import("../src/customer-account/eligibility.js");
  const { translations } = await import("../src/admin/customers/translations.mjs");
  const manager = { strapi: app.strapi, staffId: 1, canRead: true, canReviewProducts: true, canAtCost: false };
  const sku = await app.f.createProduct({ name: "Reviewed", ruName: "Reviewed", price: 150, discount: 10, purchasePrice: 110.05 });
  const approved = await approve(sku);
  assert.equal(approved.eligible, true);
  for (const [first, second, issue] of [
    [null, null, "missing"], [0, 0, "missing"], [110, 111, "conflict"], [139.95, 139.95, "higher"], [135, 135, undefined]
  ]) {
    for (const [locale, purchase_price] of [["uk", first], ["ru", second]]) {
      await app.f.products().where({ document_id: sku.documentId, locale }).update({ purchase_price });
    }
    const review = await search(sku);
    assert.equal(review.eligible, true);
    assert.equal(review.costIssue, issue);
    assert.doesNotMatch(JSON.stringify(review), /purchasePrice|139\.95|unitKop|purchaseKop/);
    if (issue) {
      for (const messages of Object.values(translations)) assert.ok(messages["customers.cost_" + issue]);
      const result = await findProducts(manager, { query: sku.compositeId });
      assert.equal(result.products[0].costIssue, undefined);
    }
  }
});
