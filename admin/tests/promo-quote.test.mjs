import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { createOrderFixtures, PROMOCODE_UID } from "./order-fixtures.mjs";
import { adminClient, startStrapi } from "./support/strapi.mjs";

const CREATE = "api::order.order.create";
const FIND = "api::promocode.promocode.find";
let app;
let strapi;
let f;
let token;

const contentToken = async (permissions) =>
  (await strapi.service("admin::api-token-content-api").create({
    name: randomUUID(), description: "", type: "custom", lifespan: null, permissions,
  })).accessKey;

before(async () => {
  app = await startStrapi({ name: "promo_quote", listen: true });
  strapi = app.strapi;
  f = createOrderFixtures(strapi);
  token = await contentToken([CREATE, FIND]);
});
after(() => app?.stop());

const request = async (body, key = token, path = "/api/orders/promo-quote") => {
  const response = await fetch(app.url + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(key && { authorization: `Bearer ${key}` }),
    },
    body: JSON.stringify(body),
  });
  const json = response.headers.get("content-type")?.includes("application/json");
  return { status: response.status, cache: response.headers.get("cache-control"), body: json ? await response.json() : await response.text() };
};

const line = ({ compositeId }, quantity = 1) => ({ compositeId, quantity });
const costPromo = async (data = {}) => f.createPromocode({
  categories: [(await f.sharedRecords()).coal.documentId],
  minAmount: 0,
  usePurchasePrice: true,
  ...data,
});
const quote = async ({ name }, items) => {
  const result = await request({ name, items });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.cache, "no-store");
  return result.body;
};

test("a quote charges once for two units at cost and neither reserves stock nor creates an order", async () => {
  const product = await f.createProduct({ name: "Selected", price: 200, discount: 10, purchasePrice: 123.45, stock: 5 });
  await f.linkSupplier(product);
  const promo = await costPromo({ discount: 99 });
  const count = await f.orderCount();
  const quoted = await quote(promo, [line(product, 2)]);
  assert.match(quoted.quoteId, /^[0-9a-f]{64}$/);
  assert.deepEqual(quoted, {
    mode: "cost", name: promo.name, quoteId: quoted.quoteId,
    lines: [{ ...line(product, 2), unitKop: 12345, totalKop: 24690, status: "cost" }],
    goodsKop: 24690, packingKop: 2000, totalKop: 26690, regularKop: 36000,
  });
  assert.deepEqual(await quote(promo, [line(product), line(product)]), quoted);
  assert.equal((await quote(promo, [line(product, 3)])).totalKop, 39035);
  assert.equal(await f.orderCount(), count);
  assert.deepEqual(await f.stock(product), [5, 5]);
});

test("the existing storefront token needs both permissions, even when the supplied code is valid", async () => {
  const product = await f.catalog.ukOnly();
  const { name } = await costPromo();
  const input = { name, items: [line(product)] };
  assert.equal((await request(input, null)).status, 401);
  for (const permission of [CREATE, FIND]) {
    const response = await request(input, await contentToken([permission]));
    assert.equal(response.status, 403);
    assert.equal(response.body.data, null);
  }
  assert.equal((await request(input)).status, 200);
});

test("an ordinary percentage code returns just the legacy public attributes and retains the original percentage", async () => {
  const product = await f.createProduct({ name: "Percent", price: 399, purchasePrice: 100, discount: 5 });
  const { coal } = await f.sharedRecords();
  const promo = await f.createPromocode({ discount: 12, categories: [coal.documentId] });
  assert.equal(promo.usePurchasePrice, false);
  const items = [line(product, 2)];
  assert.deepEqual(await quote(promo, items), {
    mode: "percent",
    promocode: {
      name: promo.name, discount: 12, dateStart: "2020-01-01T00:00:00.000Z", dateEnd: "2999-01-01T00:00:00.000Z",
      minAmount: 100, numberOfUses: 5, categories: { data: [{ attributes: { name: "coal" } }] },
    },
  });
  const { data } = await f.createOrder(items, { promocode: promo.name });
  assert.equal(data.order[0].discount, 12);
  assert.equal(data.order[0].price, 399);
  assert.equal(data.order[0].promoPricing, undefined);
});

test("a pod counts toward the minimum of a code for another category", async () => {
  const { coal } = await f.sharedRecords();
  const promo = await f.createPromocode({ categories: [coal.documentId], minAmount: 1000 });
  const eligible = await f.createProduct({ name: "Eligible", price: 400 });
  const pod = await f.createProduct({ name: "Device", category: "pod", price: 600 });
  const items = [line(eligible), line(pod)];
  const quoted = await quote(promo, items);
  assert.equal(quoted.mode, "percent");
  assert.equal(quoted.promocode.minAmount, 1000);
  const order = await f.createOrder(items, { promocode: promo.name });
  const stored = await f.storedItems(order);
  assert.equal(stored.find((item) => item.compositeId === eligible.compositeId).discount, 20);
  assert.equal(stored.find((item) => item.compositeId === pod.compositeId).discount, 0);
});

test("the Content Manager switch only affects pricing after publication", async () => {
  const admin = await adminClient(strapi, app.url);
  const product = await f.createProduct({ name: "Switch", price: 150, purchasePrice: 75.25 });
  const { coal } = await f.sharedRecords();
  const promo = await f.createPromocode({ categories: [coal.documentId] });
  const path = `/content-manager/collection-types/${PROMOCODE_UID}/${promo.documentId}`;
  const saved = await admin("PUT", path, { usePurchasePrice: true });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.data.usePurchasePrice, true);
  assert.equal((await quote(promo, [line(product)])).mode, "percent");
  const published = await admin("POST", path + "/actions/publish", {});
  assert.equal(published.status, 200, JSON.stringify(published.body));
  const current = await quote(promo, [line(product)]);
  assert.equal(current.mode, "cost");
  assert.equal(current.totalKop, 7525);
});

test("a mixed cart preserves merchandise discounts on fallback items and shows exceptions per product", async () => {
  const cost = await f.createProduct({ name: "Cost", price: 200, purchasePrice: 123.45 });
  const fallback = await f.createProduct({ name: "Fallback", price: 100, discount: 10 });
  const regular = await f.createProduct({ name: "Regular", category: "tobacco", price: 50, purchasePrice: 35 });
  for (const product of [cost, fallback, regular]) await f.linkSupplier(product);
  const promo = await costPromo();
  const items = [line(regular), line(cost, 2), line(fallback)];
  const mixed = await quote(promo, items);
  assert.deepEqual(mixed.lines, [
    { ...line(cost, 2), unitKop: 12345, totalKop: 24690, status: "cost" },
    { ...line(fallback), unitKop: 9000, totalKop: 9000, status: "fallback" },
    { ...line(regular), unitKop: 5000, totalKop: 5000, status: "regular" },
  ].sort((a, b) => a.compositeId < b.compositeId ? -1 : 1));
  assert.deepEqual([mixed.goodsKop, mixed.packingKop, mixed.totalKop, mixed.regularKop], [38690, 2000, 40690, 54000]);
  assert.deepEqual(await quote(promo, [...items].reverse()), mixed);
  const onlyRetail = await quote(promo, [line(fallback), line(regular)]);
  assert.deepEqual([onlyRetail.totalKop, onlyRetail.packingKop], [14000, 0]);
  const none = await quote(await costPromo({ categories: [] }), [line(cost)]);
  assert.deepEqual([none.lines[0].status, none.totalKop, none.packingKop], ["regular", 20000, 0]);
});

test("only a usable purchase price shared by published locales can replace the discounted price", async () => {
  const promo = await costPromo();
  for (const purchasePrice of [0, 95, 120]) {
    const product = await f.createProduct({ name: "Unsuitable", price: 100, discount: 10, purchasePrice });
    await f.linkSupplier(product);
    const result = await quote(promo, [line(product)]);
    assert.deepEqual([result.lines[0].status, result.totalKop, result.packingKop], ["fallback", 9000, 0]);
  }
  const variant = await f.createProduct({ name: "Variant", ruName: "Вариант", price: 200, purchasePrice: 123.45 });
  await f.products().where("document_id", variant.documentId).whereNull("published_at").update({ purchase_price: 1 });
  assert.equal((await quote(promo, [line(variant)])).totalKop, 12345);
  await f.products().where({ document_id: variant.documentId, locale: "ru" }).whereNotNull("published_at").update({ purchase_price: 2 });
  const inconsistent = await quote(promo, [line(variant)]);
  assert.deepEqual([inconsistent.lines[0].status, inconsistent.totalKop], ["fallback", 20000]);
  await f.products().where({ document_id: variant.documentId, locale: "ru" }).update({ purchase_price: 123.45, price: 100 });
  assert.equal((await quote(promo, [line(variant)])).lines[0].status, "fallback");
});

test("a fractional retail exception keeps its unit price and the historic line rounding", async () => {
  const product = await f.createProduct({ name: "Fractional retail", price: 123.45 });
  const result = await quote(await costPromo(), [line(product, 2)]);
  assert.deepEqual(result.lines, [{ ...line(product, 2), unitKop: 12345, totalKop: 24600, status: "fallback" }]);
  assert.deepEqual([result.goodsKop, result.totalKop, result.regularKop], [24600, 24600, 24600]);
});

test("a variant uses its own document and ranked supplier, with own stock and a zero fee taking priority", async () => {
  const first = await f.createProduct({ name: "Blue", price: 110, purchasePrice: 100 });
  const second = await f.createProduct({ name: "Red", price: 110, purchasePrice: 90.25 });
  await f.products().where("document_id", second.documentId).update({ od_id: first.odId });
  await f.linkSupplier(first, "kalyanchik-retail", 1);
  await f.linkSupplier(second, "stormhookah", 1);
  await f.linkSupplier(second, "kalyanchik-opt", 2);
  const promo = await costPromo();
  const retail = await quote(promo, [line(first)]);
  assert.deepEqual([retail.regularKop, retail.totalKop, retail.packingKop], [11000, 12000, 2000]);
  assert.equal((await quote(promo, [line(second)])).totalKop, 9025);
  strapi.config.set("order-report.packingFee", 0);
  try {
    assert.equal((await quote(promo, [line(first)])).totalKop, 10000);
  } finally {
    strapi.config.set("order-report.packingFee", 20);
  }
  await strapi.documents("api::supplier-own-stock.supplier-own-stock").create({ data: { product: first.documentId } });
  assert.equal((await quote(promo, [line(first)])).totalKop, 10000);
});

test("invalid, inactive, draft and ambiguous codes are indistinguishable and a minimum is actionable", async () => {
  const product = await f.catalog.ukOnly();
  const items = [line(product)];
  const inactive = await costPromo({ numberOfUses: 0 });
  const expired = await costPromo({ dateEnd: "2020-02-01T00:00:00.000Z" });
  const future = await costPromo({ dateStart: "2998-01-01T00:00:00.000Z" });
  const draft = await costPromo();
  await strapi.documents(PROMOCODE_UID).unpublish({ documentId: draft.documentId });
  const ambiguous = await f.createPromocode();
  await costPromo({ name: ambiguous.name });
  const valid = await costPromo();
  const overlong = await costPromo({ name: "x".repeat(101) });
  for (const name of ["", null, 2, "Unknown", valid.name.toLowerCase(), inactive.name, expired.name, future.name, draft.name, ambiguous.name, overlong.name]) {
    const { status, body, cache } = await request({ name, items });
    assert.equal(status, 400);
    assert.equal(cache, "no-store");
    assert.deepEqual(body.error.details, { code: "PROMOCODE_INVALID" });
    assert.equal(body.data, null);
  }
  const high = await costPromo({ minAmount: 101 });
  const below = await request({ name: high.name, items });
  assert.equal(below.status, 400);
  assert.deepEqual(below.body.error.details, { code: "PROMOCODE_MIN_AMOUNT", minAmount: 101 });
});

test("quotes enforce the order limits and use only published products", async () => {
  const product = await f.catalog.ukOnly(30);
  const draft = await f.createProduct({ name: "Draft", publish: false });
  const { name } = await costPromo();
  for (const items of [
    null, [], [null], [line(product, 0)], [line(product, 1.5)], [line(product, 20), line(product)],
    Array(21).fill(line(product)), [{ odId: product.odId, quantity: 1 }], [{ compositeId: "x".repeat(201), quantity: 1 }],
  ]) {
    const { status, body } = await request({ name, items });
    assert.equal(status, 400);
    assert.deepEqual(body.error.details, { code: "INVALID_ORDER" });
  }
  for (const item of [line(draft), line({ compositeId: "missing" }), line(await f.catalog.ukOnly(0))]) {
    const { status, body } = await request({ name, items: [item] });
    assert.equal(status, 400);
    assert.deepEqual(body.error.details, { code: "OUT_OF_STOCK" });
  }
});

test("the actual checkout mutation checks the quote and returns only server-priced lines", async () => {
  const product = await f.createProduct({ name: "GraphQL", price: 200, purchasePrice: 123.45, discount: 10 });
  await f.linkSupplier(product);
  const promo = await costPromo({ discount: 75 });
  const { quoteId } = await quote(promo, [line(product, 2)]);
  const create = async (promoQuoteId) => (await request({
    query: `mutation CreateOrder($data: OrderInput!) {
      createOrder(data: $data) { data { id attributes { order promocode promocodeDiscount } } }
    }`,
    variables: {
      data: {
        promocode: promo.name, promocodeDiscount: 90,
        order: [{
          ...line(product, 2), promoQuoteId, price: 1, discount: 100, purchasePrice: 1,
          promoPricing: { status: "regular", packingKop: 0 },
        }],
      },
    },
  }, token, "/graphql")).body;
  const invalid = await create("0".repeat(64));
  assert.equal(invalid.errors[0].extensions.error.details.code, "PROMOCODE_CHANGED");
  assert.deepEqual(await f.stock(product), [2, 2]);
  const response = await create(quoteId);
  assert.equal(response.errors, undefined, JSON.stringify(response.errors));
  const { id, attributes } = response.data.createOrder.data;
  assert.equal(attributes.promocode, promo.name);
  assert.equal(attributes.promocodeDiscount, 0);
  const [item] = attributes.order;
  const published = (await f.rowsOf(product.documentId)).find((row) => row.published_at);
  assert.deepEqual(item, {
    id: published.id, ...line(product, 2), odId: product.odId, name: product.name, category: "coal", price: 123.45, discount: 0,
    promoPricing: { status: "cost", packingKop: 2000 },
  });
  assert.deepEqual(await f.storedItems({ id }), [item]);
  assert.deepEqual(await f.stock(product), [0, 0]);
});

test("the editor explains purchase pricing and retains custom configuration across restarts", async () => {
  const admin = await adminClient(strapi, app.url);
  const config = async () => (await admin("GET", `/content-manager/content-types/${PROMOCODE_UID}/configuration`)).body.data.contentType;
  const current = await config();
  const field = current.metadatas.usePurchasePrice;
  assert.equal(field.edit.label, "За закупівельною ціною");
  assert.equal(field.list.label, field.edit.label);
  assert.match(field.edit.description, /замість відсоткової знижки/);
  assert.ok(current.layouts.edit.flat().some(({ name }) => name === "usePurchasePrice"));

  const service = strapi.plugin("content-manager").service("content-types");
  const model = service.findContentType(PROMOCODE_UID);
  const custom = await service.findConfiguration(model);
  custom.metadatas.name.edit.label = "Campaign";
  custom.metadatas.usePurchasePrice.edit.label = "Cost code";
  custom.metadatas.usePurchasePrice.edit.description = "Custom hint";
  await service.updateConfiguration(model, custom);
  const { configurePromocodeEditor } = await import("../src/api/promocode/utils/editor.js");
  await configurePromocodeEditor(strapi);
  const preserved = await config();
  assert.equal(preserved.metadatas.name.edit.label, "Campaign");
  assert.deepEqual(preserved.metadatas.usePurchasePrice, custom.metadatas.usePurchasePrice);
  assert.deepEqual(preserved.layouts, current.layouts);
});
