import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { CANCELLED, PROCESSING, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";
import { digest } from "./support/customer.mjs";

const secret = digest();
const phone = "+380 67 500 10 00";
let app;
let f;
const uid = "api::customer-order.customer-order";
const run = async (...args) => {
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ["scripts/index-customer-orders.js", ...args]);
  assert.equal(stderr, "");
  assert.doesNotMatch(stdout, /675001000|3800|Buyer/);
  return JSON.parse(stdout);
};
before(async () => {
  app = await startStrapi({ name: "customer_order_index", env: { CUSTOMER_ORDER_INDEX_SECRET: secret } });
  f = createOrderFixtures(app.strapi);
});
after(() => app?.stop());

test("legacy cancelled order and unresolved submissions stay distinct", { skip: SKIP_REASON }, async () => {
  const base = { name: "Buyer", phone_number: phone, status: CANCELLED, stock_reserved: false, order: [{ name: "Old" }] };
  const old = await f.insertOrder(base);
  await f.insertOrder({ ...base, phone_number: "3800675001000" });
  await f.insertOrder({ ...base, phone_number: "067-500-10-00", idempotency_key: randomUUID() });
  await f.insertOrder({ ...base, status: PROCESSING, idempotency_key: randomUUID() });
  const original = await f.orders().orderBy("id");
  const dry = await run();
  assert.equal(dry.documents, 4);
  assert.equal(dry.exact, 2);
  assert.equal(dry.distinctPhones, 1);
  assert.equal(dry.repeatGroups, 1);
  assert.equal(dry.ambiguous, 1);
  assert.equal(dry.skipped, 1);
  assert.equal(dry.missing, 3);
  assert.equal(await app.strapi.db.query(uid).count(), 0);
  assert.equal((await run("--apply", "--page-size=1")).written, 3);
  const rows = await app.strapi.db.query(uid).findMany();
  const row = rows.find((record) => record.orderDocumentId === old.documentId);
  assert.equal(row.customerId, null);
  assert.equal(row.access, "none");
  assert.equal(row.matchState, "exact");
  assert.match(row.phoneDigest, /^[a-f0-9]{64}$/);
  assert.equal(rows.filter((record) => record.phoneDigest === row.phoneDigest).length, 2);
  assert.equal(rows.find((record) => record.matchState === "review").phoneDigest, null);
  assert.deepEqual(await f.orders().orderBy("id"), original);
});

test("second index pass preserves grants and revocations even when buyer phone changes", { skip: SKIP_REASON }, async () => {
  const { strapi } = app;
  const { indexOrder } = await import("../src/customer-account/order-index.js");
  const legacy = await f.insertOrder({ phone_number: phone, status: CANCELLED, stock_reserved: false });
  const orderDocumentId = legacy.documentId;
  const where = { orderDocumentId };
  assert.deepEqual(await indexOrder({ ...legacy, phoneNumber: phone, orderStatus: CANCELLED }, strapi),
    { orderDocumentId, matchState: "exact" });
  const db = strapi.db.query(uid);
  const initial = await db.findOne({ where });
  const data = { customerId: randomUUID(), source: "manager", access: "view", revision: 4 };
  await db.update({ where, data: { ...data } });
  await f.updateOrder(legacy, { phoneNumber: "+380 67 000 22 11" });
  const edited = await db.findOne({ where });
  assert.notEqual(edited.phoneDigest, initial.phoneDigest);
  for (const [field, value] of Object.entries(data)) assert.equal(edited[field], value);
  assert.equal((await run("--dry-run")).assigned, 1);
  await db.update({ where, data: { access: "revoked", revision: 5 } });
  const revoked = await db.findOne({ where });
  await run("--apply");
  assert.equal((await run("--apply")).written, 0);
  assert.equal((await run("--dry-run")).missing, 0);
  assert.deepEqual(await db.findOne({ where }), revoked);
});
