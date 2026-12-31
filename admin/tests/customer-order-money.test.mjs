import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { claimsApp } from "./support/claims.mjs";
import { pack, packingBasket, portion } from "./support/packing-basket.mjs";
import { consent, priceFixture, saleFixture } from "./support/customer-pricing.mjs";

let app;
before(async () => { app = await claimsApp("customer_order_money"); });
after(() => app?.stop());

test("percent receipt matches quote", async () => {
  const { draft, q } = await saleFixture(app, true);
  const { receipt } = await draft.submit();
  assert.equal(q.totalKop, 140200);
  assert.equal(receipt.totalKop, 140200);
  assert.equal(receipt.goodsKop, 140200);
  assert.equal(receipt.packingKop, 0);
  assert.equal(receipt.packingState, "none");
  assert.equal(receipt.contentRevision, 1);
  assert.equal(receipt.value, 1402);
  assert.deepEqual(receipt.items.map((item) => item.price).sort(), [250, 351, 450]);
});

const ledger = (order) => app.strapi.db.query("api::order-payment-entry.order-payment-entry").findMany({
  where: { orderDocumentId: order.documentId }, orderBy: { id: "asc" },
});

let messageId = 100;
async function marker(order, text, id = ++messageId) {
  const { saveComment, describeMessage } = await import("../src/order-telegram/comments.js");
  const { runOrderCommand } = await import("../src/api/order/utils/order-commands.js");
  const { parseComment } = await import("../src/order-telegram/commands.js");
  const message = { message_id: id, date: Math.floor(Date.now() / 1000), from: { id: 42, first_name: "Staff" }, text };
  const comment = await saveComment(app.strapi, order.id, describeMessage(message, -1009876543210));
  const run = () => runOrderCommand(app.strapi, order.id, {
    comment, author: { commentMessageId: message.message_id }, admin: true, command: parseComment(text),
  });
  const result = await run();
  assert.ok((await run()).repeated);
  return result;
}

async function floorSale() {
  const { buyer, quoteFor, approve, token } = await priceFixture(app);
  const product = await app.f.createProduct({ name: "Floor", ruName: "Floor", price: 200, purchasePrice: 194.05, stock: 20 });
  await approve(product);
  const items = [{ compositeId: product.compositeId, quantity: 1 }];
  const q = await quoteFor({ lines: items });
  const draft = await app.prepare({ items, expectedTotal: undefined, ...consent(q) }, undefined, buyer);
  const { receipt, ref } = await draft.submit();
  const order = await app.strapi.db.query("api::order.order").findOne({ where: { id: Number(receipt.transaction_id) } });
  const read = async () => (await app.post("query", {
    ref, sessionVersion: buyer.sessionVersion, kind: "detail", customerSessionDigest: buyer.sessionDigest,
  }, token)).body;
  return { order, product, draft, read, receipt };
}

const amounts = ({ totalKop, paidKop, refundedKop, netReceivedKop, dueKop, refundDueKop }) =>
  [totalKop, paidKop, refundedKop, netReceivedKop, dueKop, refundDueKop];

test("concurrent paid markers and a later restatement never erase a partial or full refund", async () => {
  const { order, draft, read, product, receipt } = await floorSale();
  await Promise.all([marker(order, "💳"), marker(order, "💳")]);
  await marker(order, "💸 51");
  await marker(order, "💳");
  assert.deepEqual(amounts((await read()).money), [19405, 19405, 5100, 14305, 5100, 0]);
  await Promise.all([marker(order, "💸"), marker(order, "💸")]);
  await marker(order, "💳");
  assert.deepEqual(amounts((await read()).money), [19405, 19405, 19405, 0, 19405, 0]);
  const entries = await ledger(order);
  assert.deepEqual(entries.map((e) => [e.kind, Number(e.amountKop)]), [["payment", 19405], ["refund", 5100], ["refund", 14305]]);
  assert.equal(new Set(entries.map((e) => e.eventId)).size, 3);
  assert.deepEqual((await draft.submit()).receipt, receipt);
  assert.deepEqual(await app.f.stock(product), [19, 19, 19, 19]);
});

test("paid and refund reversals are auditable corrections and never extra cash movements", async () => {
  const { order, read } = await floorSale();
  for (const text of ["💳", "💸 51", "💸 ні", "💸 ні", "💳 ні", "💳 ні"]) await marker(order, text);
  assert.deepEqual(amounts((await read()).money), [19405, 0, 0, 0, 19405, 0]);
  for (const text of ["💳", "💸"]) await marker(order, text);
  assert.deepEqual((await ledger(order)).map((e) => e.kind),
    ["payment", "refund", "undoRefund", "undoPayment", "payment", "refund"]);
  assert.deepEqual(amounts((await read()).money), [19405, 19405, 19405, 0, 19405, 0]);
});

test("overpayment can exceed the amended total, and a subsequent increase takes only the difference", async () => {
  const { order, draft, read, propose, accept, snapshot, coal, q } = await saleFixture(app, true);
  const position = q.lines.find((line) => line.compositeId === coal.compositeId).lineId;
  const initial = await snapshot(1);
  const money = async () => (await read()).body.money;
  await marker(order, "💳");
  const { proposal } = await propose("remove", [{ position, quantity: 2 }], "client_refused");
  await accept(proposal);
  await accept(proposal);
  assert.deepEqual(amounts(await money()), [70000, 140200, 0, 140200, 0, 70200]);
  await marker(order, "💸 702");
  await marker(order, "💸 702");
  assert.deepEqual(amounts(await money()), [70000, 140200, 70200, 70000, 0, 0]);
  const restore = await propose("restore", [{ position, quantity: 2 }]);
  await accept(restore.proposal);
  assert.equal((await money()).dueKop, 70200);
  await marker(order, "💳");
  await marker(order, "💳");
  assert.deepEqual(amounts(await money()), [140200, 210400, 70200, 140200, 0, 0]);
  assert.deepEqual((await ledger(order)).map((e) => Number(e.amountKop)), [140200, 70200, 70200]);
  assert.deepEqual(await snapshot(1), initial);
  assert.equal((await draft.submit()).receipt.totalKop, 140200);
  assert.deepEqual(await app.f.stock(coal), [18, 18, 18, 18]);
});

test("only permitted managers can record exact partial payments, actual costs and returns once", async () => {
  const { adminClient } = await import("./support/strapi.mjs");
  const { order, read, buyer, token } = await saleFixture(app, "cost");
  const role = await app.strapi.service("admin::role").create({ name: "Unauthorised", description: "" });
  const clerk = await adminClient(app.strapi, app.url, { role: role.id });
  const request = { documentId: order.documentId, expectedRevision: 1, actionId: "sale-payment-1", kind: "payment", amountKop: 10005 };
  assert.equal((await app.admin("order-money", request, clerk)).status, 403);
  const [a, b] = await Promise.all([app.staff("order-money", request), app.staff("order-money", request)]);
  assert.deepEqual(a, b);
  assert.deepEqual(amounts(a.money), [132050, 10005, 0, 10005, 122045, 0]);
  assert.equal((await app.admin("order-money", { ...request, amountKop: 10 })).status, 409);
  assert.equal((await app.admin("order-money", { ...request, actionId: "sale-payment-2" })).status, 409);
  const exact = (kind, amountKop, expectedRevision, extra = {}) => app.staff("order-money", {
    documentId: order.documentId, expectedRevision, actionId: "operation-" + expectedRevision, kind, amountKop, ...extra,
  });
  const cost = await exact("packingCost", 1705, a.revision);
  assert.equal(cost.packingCostKop, 1705);
  const paid = await exact("payment", 122045, cost.revision);
  const refunded = await exact("refund", 5135, paid.revision, { packingKop: 1205 });
  assert.deepEqual(amounts(refunded.money), [132050, 132050, 5135, 126915, 5135, 0]);
  const view = (await read()).body;
  assert.deepEqual(view.money, refunded.money);
  assert.doesNotMatch(JSON.stringify(view), /packingCost|purchaseKop|operationKey|privateTerms|staffId|sale-payment/);
  const list = await app.post("query", { kind: "list", customerSessionDigest: buyer.sessionDigest, sessionVersion: buyer.sessionVersion }, token);
  assert.deepEqual(list.body.items[0].money, view.money);
  assert.equal((await ledger(order)).length, 4);
});

for (const split of [false, true]) {
  test("account shutdown preserves authorized fulfillment of the " + (split ? "split" : "fixed") + " sale", async () => {
    const { adminClient } = await import("./support/strapi.mjs");
    const { ORDER_UID } = await import("./order-fixtures.mjs");
    const { strapi } = app;
    const sale = split ? await (await packingBasket(app)).reserve() : await saleFixture(app, "cost");
    const { order, buyer, token, draft } = sale;
    const { documentId } = order;
    const { receipt, ref } = await draft.submit();
    const owner = await app.right(order);
    const total = split ? 83500 : 132050;
    const refund = split ? 3500 : 1223;
    const fields = ["order", "orderStatus", "paid", "refund"];
    const actor = async (name, readable, payments = true) => {
      const roles = strapi.service("admin::role");
      const role = await roles.create({ name: name + (split ? " split" : " fixed"), description: "" });
      const grants = readable.length ? [{
        subject: ORDER_UID, action: "plugin::content-manager.explorer.read", properties: { fields: readable }, conditions: [],
      }] : [];
      const action = payments ? "admin::customer-account.payments" : "admin::customer-account.read";
      await roles.assignPermissions(role.id, [...grants, { action, subject: null, properties: {}, conditions: [] }]);
      return adminClient(strapi, app.url, { role: role.id });
    };
    const manager = await actor("Payments", fields);
    const restricted = [await actor("Directory", fields, false), await actor("No read permission", [])];
    for (const missing of fields) {
      restricted.push(await actor("Without " + missing, fields.filter((field) => field !== missing)));
    }
    const inspect = () => app.staff("order-money", { documentId }, manager);
    if (split) {
      await sale.record(1, sale.split);
      assert.equal((await sale.decide((await sale.read()).proposal)).status, 200);
    }
    const accepted = await inspect();
    assert.equal(accepted.money.totalKop, total);
    const flags = ["customer-account.percentEnabled", "customer-account.atCostEnabled", "customer-account.enabled", "order-portal.enabled"];
    const settings = flags.map((key) => strapi.config.get(key));
    try {
      for (const key of flags.slice(0, 2)) strapi.config.set(key, false);
      assert.deepEqual((await inspect()).money, accepted.money);
      strapi.config.set("customer-account.enabled", false);
      const detail = await app.post("query", {
        kind: "detail", ref, customerSessionDigest: buyer.sessionDigest, sessionVersion: buyer.sessionVersion,
      }, token);
      assert.equal(detail.status, 403);
      assert.deepEqual(detail.body, { error: "ORDER_ACCESS" });
      assert.equal((await app.admin("claims")).status, 404);
      assert.equal((await app.admin("search", { query: buyer.email }, manager)).status, 403);
      assert.deepEqual((await inspect()).money, accepted.money);
      const payment = { documentId, actionId: "payment-off", expectedRevision: accepted.revision, kind: "payment", amountKop: total };
      for (const who of restricted) {
        for (const body of [{ documentId }, payment]) {
          const denied = await app.admin("order-money", body, who);
          assert.equal(denied.status, 403);
          assert.ok(denied.body.data == null);
        }
      }
      const legacy = await app.legacy("+380672310004");
      assert.equal((await app.admin("order-money", { documentId: legacy.documentId }, manager)).status, 404);
      if (split) await app.staff("order-money", {
        documentId, actionId: "check-off", kind: "checkContents", expectedRevision: accepted.revision,
      }, manager);
      payment.expectedRevision = (await inspect()).revision;
      const paid = await app.staff("order-money", payment, manager);
      assert.equal(paid.money.paidKop, total);
      const change = {
        documentId, actionId: "return-off", expectedRevision: paid.revision, kind: "refund",
        amountKop: refund, ...(split && { packingKop: refund }),
      };
      const result = await app.staff("order-money", change, manager);
      assert.equal(result.money.refundedKop, refund);
      assert.deepEqual(await app.staff("order-money", change, manager), result);
      strapi.config.set("order-portal.enabled", false);
      assert.equal((await app.admin("order-money", { documentId }, manager)).status, 404);
      assert.equal((await app.admin("order-money", change, manager)).status, 404);
    } finally {
      flags.forEach((key, index) => strapi.config.set(key, settings[index]));
    }
    const view = await app.post("query", {
      kind: "detail", ref, customerSessionDigest: buyer.sessionDigest, sessionVersion: buyer.sessionVersion,
    }, token);
    assert.equal(view.body.money.totalKop, total);
    assert.equal(view.body.money.refundedKop, refund);
    assert.equal(view.body.money.paidKop, total);
    assert.deepEqual(await app.right(order), owner);
    assert.deepEqual((await draft.submit()).receipt, receipt);
    assert.equal((await ledger(order)).filter((entry) => entry.kind === "refund").length, 1);
  });
}

test("unapproved prices stop dispatch, payment and final receipts without treating unknown as free", async () => {
  const { order, read } = await saleFixture(app);
  const db = app.strapi.db.query("api::order-pricing.order-pricing");
  const row = await db.findOne({ where: { orderDocumentId: order.documentId } });
  const { SHIPPED } = await import("./order-fixtures.mjs");
  for (const state of ["estimated", "unknown"]) {
    const quote = { ...row.quote, packingState: state, packingKop: state === "unknown" ? null : 2000,
      totalKop: state === "unknown" ? null : 143800 };
    await db.update({ where: { id: row.id }, data: { quote } });
    assert.equal((await marker(order, "💳")).outcome, "rejected");
    await assert.rejects(app.f.updateOrder(order, { orderStatus: SHIPPED }), /review.*manager/i);
    const { money } = (await read()).body;
    assert.equal(money.dueKop, null);
    assert.equal(money.balanceKop, null);
    assert.equal(money.packingState, state);
    assert.equal(money.packingKop, quote.packingKop);
  }
  assert.equal((await ledger(order)).length, 0);
});

test("cancelling keeps the agreement and only returns money actually received", async () => {
  const { CANCELLED } = await import("./order-fixtures.mjs");
  for (const paid of [false, true]) {
    const { order, draft, read } = await floorSale();
    if (paid) {
      await marker(order, "💳");
      await marker(order, "💸 51");
    }
    await app.f.updateOrder(order, { orderStatus: CANCELLED });
    const result = await marker(order, "💸");
    assert.equal(result.outcome, paid ? "payment" : "rejected");
    if (paid) assert.equal(result.returnedKop, 14305);
    assert.notEqual((await marker(order, "💸")).outcome, "payment");
    const gross = paid ? 19405 : 0;
    assert.deepEqual(amounts((await read()).money), [19405, gross, gross, 0, 0, 0]);
    assert.equal((await draft.submit()).receipt.totalKop, 19405);
  }
});

test("reopening restores only the amount returned for cancellation, preserving earlier goods returns", async () => {
  const { CANCELLED, PROCESSING } = await import("./order-fixtures.mjs");
  const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
  const { createPricedSheet } = await import("./support/priced-sheet.mjs");
  const { SHEET: { income } } = await import("../src/order-report/layout.js");
  for (const prior of [0, 5100]) {
    const { order, read, draft, receipt } = await floorSale();
    const sheet = createPricedSheet(app.strapi);
    const sync = () => syncOrderToSheet(app.strapi, sheet.client, order.id);
    const cells = (...columns) => columns.map((column) => sheet.cell(income, column + "2"));
    await marker(order, "💳");
    if (prior) await marker(order, "💸 51");
    await app.f.updateOrder(order, { orderStatus: CANCELLED });
    await marker(order, "💸");
    assert.equal((await marker(order, "💸")).outcome, "same");
    const balance = 19405 - prior;
    assert.equal((await ledger(order)).at(-1).details.adjustmentKop, balance);
    await sync();
    assert.deepEqual(cells("G", "X", "AB", "AC", "AF"), [194.05, 194.05, 0, prior / 100, balance / 100]);
    await app.f.updateOrder(order, { orderStatus: PROCESSING });
    const { money, revision } = await read();
    assert.equal(money.collectibleKop, balance);
    assert.equal(money.dueKop, 19405);
    await sync();
    if (!prior) {
      assert.deepEqual(cells("I", "AB"), ["Перевірити", 0]);
      assert.equal((await marker(order, "💳")).outcome, "payment");
    } else {
      await app.staff("order-money", {
        documentId: order.documentId, expectedRevision: revision, actionId: "reopened-payment", kind: "payment", amountKop: balance,
      });
    }
    assert.equal((await marker(order, "💳")).outcome, "same");
    assert.deepEqual(amounts((await read()).money), [19405, 19405 + balance, 19405, balance, prior, 0]);
    await sync();
    assert.deepEqual(cells("I", "AB", "AE", "AF"), ["Так", prior ? -51 : 0, (19405 + balance) / 100, balance / 100]);
    assert.equal((await sync()).income, "unchanged");
    assert.deepEqual((await draft.submit()).receipt, receipt);
  }
});

test("a fresh sheet cannot write an unapproved extension or a mismatched column", async () => {
  const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
  const { createFakeSheet } = await import("./support/fake-sheet.mjs");
  const { order } = await saleFixture(app, true);
  const sheet = createFakeSheet();
  await assert.rejects(syncOrderToSheet(app.strapi, sheet.client, order.id), /layout/i);
  assert.deepEqual(sheet.calls.filter(({ method }) => !["sheetGrids", "batchGet"].includes(method)), []);
});

test("partial collection then refund uses the received quantity, immutable cost and one fee", async () => {
  const { buildReportAmounts } = await import("../src/order-report/model.js");
  const { order, snapshot, q, coal } = await saleFixture(app, true);
  const sale = await snapshot(1);
  const lineId = q.lines.find((line) => line.compositeId === coal.compositeId).lineId;
  const received = [{ lineId, quantity: 1 }];
  const entries = [{ kind: "payment", amountKop: 35100 }, { kind: "refund", amountKop: 510 }];
  const report = buildReportAmounts(order, sale, received, entries);
  assert.equal(report.revenueKop, 34590);
  assert.equal(report.goodsCostKop, 30025);
  assert.equal(report.packingCostKop, 2000);
  assert.equal(report.netKop, 2565);
  assert.throws(() => buildReportAmounts(order, sale, [{ lineId, quantity: 3 }], entries), /quantity/i);
  const unknown = structuredClone(sale);
  unknown.privateTerms.lines.find((item) => item.lineId === lineId).purchaseKop = null;
  assert.equal(buildReportAmounts(order, unknown, received, entries).netKop, null);
});

test("a return cannot exceed remaining goods or packing, and full return allocates both", async () => {
  const { order, read } = await saleFixture(app, "cost");
  await marker(order, "💳");
  const refund = async (amountKop, packingKop) => {
    const { revision: expectedRevision } = (await read()).body;
    return app.admin("order-money", {
      documentId: order.documentId, expectedRevision, actionId: "allocation-" + expectedRevision, kind: "refund", amountKop, packingKop,
    });
  };
  assert.equal((await refund(132050, 0)).status, 400);
  assert.equal((await refund(5025, 500)).status, 200);
  assert.equal((await refund(127025, 1499)).status, 400);
  assert.equal((await refund(127025, 1501)).status, 400);
  const { status, body } = await refund(127025);
  assert.equal(status, 200);
  const { refundedGoodsKop, refundedPackingKop, collectibleKop, dueKop } = body.data.money;
  assert.deepEqual([refundedGoodsKop, refundedPackingKop, collectibleKop, dueKop], [130050, 2000, 0, 132050]);
});

test("a return does not create a new manual collection on an unchanged agreement", async () => {
  const { order, read } = await saleFixture(app, "cost");
  await marker(order, "💳");
  const { revision } = (await read()).body;
  const { money, revision: expectedRevision } = await app.staff("order-money", {
    documentId: order.documentId, expectedRevision: revision, actionId: "initial-refund", kind: "refund", amountKop: 6725, packingKop: 1605,
  });
  assert.equal(money.collectibleKop, 0);
  assert.equal((await app.admin("order-money", {
    documentId: order.documentId, expectedRevision, actionId: "invalid-repayment", kind: "payment", amountKop: 6725,
  })).status, 400);
  await marker(order, "💸");
  assert.equal((await read()).body.money.netReceivedKop, 0);
});

test("a return before a reduction preserves historical allocation and allows the full remaining cash back", async () => {
  const { order, read, q, coal, propose, accept, snapshot } = await saleFixture(app, true);
  await marker(order, "💳");
  await marker(order, "💸 51");
  const position = q.lines.find((line) => line.compositeId === coal.compositeId).lineId;
  const { proposal } = await propose("remove", [{ position, quantity: 2 }], "client_refused");
  await accept(proposal);
  const { revision: expectedRevision, money } = (await read()).body;
  assert.equal(money.refundDueKop, 65100);
  const result = await app.admin("order-money", {
    documentId: order.documentId, expectedRevision, actionId: "remaining-return", kind: "refund", amountKop: 135100,
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.data.money.netReceivedKop, 0);
  const entries = await ledger(order);
  assert.equal(entries[1].details.adjustmentKop, 0);
  assert.equal(entries[2].details.adjustmentKop, 70200);
  const { buildReportAmounts } = await import("../src/order-report/model.js");
  assert.equal(buildReportAmounts(order, await snapshot(2), null, entries).revenueKop, 0);
});

test("historical cost unchanged on a verified sheet with exact positions, manual cells and formula rechecks", async () => {
  const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
  const { createPricedSheet } = await import("./support/priced-sheet.mjs");
  const { SHEET: { income, positions } } = await import("../src/order-report/layout.js");
  const { order, product } = await floorSale();
  const sheet = createPricedSheet(app.strapi);
  const run = () => syncOrderToSheet(app.strapi, sheet.client, order.id);
  await app.strapi.documents("api::product.product").update({
    documentId: product.documentId, locale: "uk", status: "published", data: { purchasePrice: 123.45 },
  });
  await run();
  assert.equal(sheet.cell(income, "G2"), 194.05);
  assert.equal(sheet.cell(income, "AB2"), 0);
  assert.equal(sheet.cell(positions, "J2"), 0);
  assert.equal(sheet.cell(positions, "N2"), 194.05);
  assert.equal(sheet.cell(positions, "O2"), 194.05);
  assert.equal((await run()).income, "unchanged");
  sheet.setCell(positions, "J2", 10);
  sheet.setCell(income, "I2", "manual");
  sheet.setCell(income, "U2", 10);
  sheet.setCell(income, "J2", 132);
  await marker(order, "💳");
  await run();
  assert.equal(sheet.cell(income, "AB2"), 9.41);
  assert.deepEqual(["I2", "U2", "J2"].map((key) => sheet.cell(income, key)), ["manual", 10, 132]);
  assert.equal(sheet.cell(positions, "J2"), 10);
  const before = sheet.writes().length;
  sheet.setCell(income, "Y1", "other");
  await assert.rejects(run(), /layout/i);
  assert.equal(sheet.writes().length, before);
  const second = createPricedSheet(app.strapi);
  second.formulas[income].Q = "=1";
  await assert.rejects(syncOrderToSheet(app.strapi, second.client, order.id), /layout/i);
  assert.equal(second.writes().length, 0);
});

test("a mixed code sheet separates fixed packing, payment, returned fee and historical expenses", async () => {
  const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
  const { createPricedSheet } = await import("./support/priced-sheet.mjs");
  const { SHEET: { income, positions } } = await import("../src/order-report/layout.js");
  const { order, read, coal, q, propose, accept } = await saleFixture(app, "cost");
  const sheet = createPricedSheet(app.strapi);
  const run = () => syncOrderToSheet(app.strapi, sheet.client, order.id);
  const values = (...columns) => columns.map((key) => sheet.cell(income, key + "2"));
  await run();
  assert.deepEqual(values("G", "U", "AG", "Z", "AB"), [1320.5, 20, 20, undefined, 228.5]);
  const position = q.lines.find((line) => line.compositeId === coal.compositeId).lineId;
  const coalRow = sheet.findRow(positions, "M", order.documentId + ":" + position);
  assert.equal(sheet.cell(positions, "N" + coalRow), 300.25);
  assert.equal(sheet.cell(positions, "O" + coalRow), 600.5);
  await marker(order, "💳");
  for (const action of [{ kind: "refund", amountKop: 6725, packingKop: 1605 }, { kind: "packingCost", amountKop: 931 }]) {
    await app.staff("order-money", {
      documentId: order.documentId, expectedRevision: (await read()).body.revision, actionId: "exact-" + action.kind, ...action,
    });
  }
  await run();
  assert.deepEqual(values("X", "AG", "Z", "AB", "AC", "AD", "AE"), [67.25, 20, 9.31, 171.94, 51.2, 16.05, 1320.5]);
  const { proposal } = await propose("remove", [{ position, quantity: 1 }], "client_refused");
  await accept(proposal);
  await run();
  assert.deepEqual(values("G", "AG", "Z"), [1059, 0, 9.31]);
  assert.equal(sheet.cell(positions, "N" + coalRow), 359);
  assert.equal(sheet.cell(positions, "O" + coalRow), 359);
  assert.equal(sheet.cell(positions, "O5"), 0);
});

test("registered staff receipts refresh prices, packing, amendments and exact settlement without private costs", async () => {
  const { join } = await import("node:path");
  const { SRC, load } = await import("./support/storefront-modules.mjs");
  const { buildStoredOrderPosts } = load(join(SRC, "lib/orderNotifier.ts"));
  const { fakeClient } = await import("./support/telegram-client.mjs");
  const { registerOrderPosts, postsOf, linesMatchPost } = await import("../src/order-telegram/posts.js");
  const { refreshOrderHeader } = await import("../src/order-telegram/header.js");
  const { strapi } = app;
  strapi.orderTelegramClient = fakeClient();
  strapi.config.set("order-telegram", { channelId: -100101, groupId: -100102 });
  for (const code of [true, "cost"]) {
    const { order, propose, accept, coal, q } = await saleFixture(app, code);
    const posts = buildStoredOrderPosts(order, order.id).map((post) => ({ ...post, messageId: ++messageId }));
    assert.equal(posts[0].snapshot.version, 3);
    assert.equal(await registerOrderPosts(strapi, order.id, posts), 1);
    assert.match(posts[0].text, code === true ? /1402 грн/ : /1320\.50 грн/);
    assert.equal(posts[0].text.match(/Пакування:/g).length, 1);
    await marker(order, "💳");
    const position = q.lines.find((line) => line.compositeId === coal.compositeId).lineId;
    const { proposal } = await propose("remove", [{ position, quantity: 1 }], "client_refused");
    await accept(proposal);
    await strapi.db.settleTransactionHooks();
    await refreshOrderHeader(strapi, order.id);
    const current = await strapi.db.query("api::order.order").findOne({ where: { id: order.id } });
    assert.equal(await linesMatchPost(strapi, current), true);
    const [post] = await postsOf(strapi, order.id);
    assert.match(post.text, /1059 грн/);
    assert.match(post.text, /359 грн/);
    assert.doesNotMatch(post.text, /12%|закупівельною|371\.5|privateTerms|operationKey/);
    assert.match(post.header, code === true ? /343 грн/ : /261\.50 грн/);
    current.order.find((item) => item.position === position).salePricing.unitKop += 1;
    assert.equal(await linesMatchPost(strapi, current), false);
  }
});

test("lost receipt response permits one purchase across devices, one retry and distinct private refund events", async () => {
  const { order, draft, token, buyer, q, coal, propose, accept, snapshot } = await saleFixture(app, true);
  const { ref, receipt, replayed } = await draft.submit();
  assert.ok(replayed);
  assert.match(receipt.purchaseId, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(![ref, order.idempotencyKey, order.documentId, draft.guest, buyer.sessionDigest].includes(receipt.purchaseId));
  const request = (actionId, sessionVersion = buyer.sessionVersion) => app.post("action", {
    sessionDigest: draft.guest, customerSessionDigest: buyer.sessionDigest,
    command: { kind: "claimPurchase", ref, purchaseId: receipt.purchaseId, actionId, sessionVersion },
  }, token);
  assert.equal((await request("expires-now", "stale")).status, 403);
  const prices = app.strapi.db.query("api::order-pricing.order-pricing");
  const first = await prices.findOne({ where: { orderDocumentId: order.documentId } });
  for (const packingState of ["estimated", "unknown"]) {
    await prices.update({ where: { id: first.id }, data: { quote: { ...q, packingState } } });
    assert.equal((await request("pending-order")).status, 403);
  }
  await prices.update({ where: { id: first.id }, data: { quote: first.quote } });
  assert.deepEqual((await snapshot(1)).quote, first.quote);
  await app.f.updateOrder(order, { department: "Warehouse 21" });
  const current = await prices.findOne({ where: { orderDocumentId: order.documentId, contentRevision: 2 } });
  await prices.update({ where: { id: current.id }, data: { quote: { ...current.quote, packingState: "estimated" } } });
  assert.equal((await request("current-pending")).status, 403);
  await prices.update({ where: { id: current.id }, data: { quote: current.quote } });
  const ids = ["desktop-purchase", "mobile-purchase"];
  const results = await Promise.all(ids.map((id) => request(id)));
  assert.deepEqual(results.map(({ body }) => body.purchase).sort(), [false, true]);
  const won = results.findIndex(({ body }) => body.purchase);
  assert.deepEqual((await request(ids[won])).body, { purchase: true });
  const position = q.lines.find((line) => line.compositeId === coal.compositeId).lineId;
  const { proposal } = await propose("remove", [{ position, quantity: 1 }], "client_refused");
  await accept(proposal);
  assert.equal((await request("after-edit")).body.purchase, false);
  assert.deepEqual((await draft.submit()).receipt, receipt);
  for (const text of ["💳", "💸 51", "💸", "💸"]) await marker(order, text);
  const returns = (await ledger(order)).filter((entry) => entry.kind === "refund");
  const events = returns.map((entry) => entry.details.commerce);
  assert.deepEqual(events.map((entry) => entry.value), [51, 1008]);
  assert.equal(new Set(events.map((event) => event.event_id)).size, 2);
  for (const event of events) {
    assert.equal(event.transaction_id, receipt.purchaseId);
    assert.deepEqual(Object.keys(event).sort(), ["currency", "event", "event_id", "transaction_id", "value"]);
    assert.ok(!returns.some((entry) => entry.eventId === event.event_id));
  }
});

test("cash retained after a reduction absorbs earlier credits but not a later separate return", async () => {
  const { buildReportAmounts } = await import("../src/order-report/model.js");
  const { order, read, q, coal, propose, accept, snapshot } = await saleFixture(app, "cost");
  const position = q.lines.find((line) => line.compositeId === coal.compositeId).lineId;
  const change = async (kind, amountKop, packingKop) => {
    const { revision: expectedRevision } = (await read()).body;
    return app.staff("order-money", {
      documentId: order.documentId, actionId: "record-" + expectedRevision, expectedRevision, kind, amountKop, packingKop,
    });
  };
  await change("payment", 31550);
  await change("payment", 100500);
  await change("packingCost", 1732);
  await change("refund", 6725, 1605);
  const { proposal } = await propose("remove", [{ position, quantity: 1 }], "supplier_out");
  await accept(proposal);
  const sale = await snapshot(2);
  assert.equal(sale.quote.totalKop, 102025);
  const { money } = await change("refund", 23300);
  assert.deepEqual([money.netReceivedKop, money.collectibleKop, money.refundDueKop], [102025, 0, 0]);
  const entries = await ledger(order);
  const report = (payments, manual) => buildReportAmounts(order, sale, null, payments,
    manual ? { shares: new Map([[position, 10]]) } : {});
  assert.equal(report(entries).goodsCostKop, 77175);
  assert.equal(report(entries).netKop, 23118);
  assert.equal(report(entries, true).netKop, 26121);
  const after = [...entries.slice(0, 3), { kind: "refund", amountKop: 30025, details: { adjustmentKop: 30025 } }, entries[3]];
  assert.equal(report(after).netKop, 16393);
  assert.equal(report(after, true).netKop, 19396);
});

test("first delivery after a price amendment registers the original sale and refreshes to current terms", async () => {
  const { join } = await import("node:path");
  const { SRC, load } = await import("./support/storefront-modules.mjs");
  const { buildStoredOrderPosts } = load(join(SRC, "lib/orderNotifier.ts"));
  const { fakeClient } = await import("./support/telegram-client.mjs");
  const { registerOrderPosts, postsOf } = await import("../src/order-telegram/posts.js");
  const { refreshOrderHeader } = await import("../src/order-telegram/header.js");
  const { strapi } = app;
  strapi.orderTelegramClient = fakeClient();
  strapi.config.set("order-telegram", { channelId: -100101, groupId: -100102 });
  const { order, propose, accept, coal, q, draft, buyer, token } = await saleFixture(app, true);
  const position = q.lines.find((line) => line.compositeId === coal.compositeId).lineId;
  const { proposal } = await propose("remove", [{ position, quantity: 1 }], "client_refused");
  await accept(proposal);
  const replay = await app.post("submit", {
    sessionDigest: draft.guest, customerSessionDigest: buyer.sessionDigest, checkout: draft.checkout, replayOnly: true,
  }, token);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.receipt.totalKop, 140200);
  const posts = buildStoredOrderPosts(replay.body.notification, order.id).map((post) => ({ ...post, messageId: ++messageId }));
  assert.match(posts[0].text, /1402 грн/);
  assert.equal(await registerOrderPosts(strapi, order.id, posts), 1);
  await strapi.db.settleTransactionHooks();
  await refreshOrderHeader(strapi, order.id);
  assert.match((await postsOf(strapi, order.id))[0].text, /1059 грн/);
  assert.equal(await registerOrderPosts(strapi, order.id, posts), 1);
});

test("an ordinary choice preserves the agreed sale across delivery edits and disabling the price rule", async () => {
  const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
  const { createPricedSheet } = await import("./support/priced-sheet.mjs");
  const { SHEET: { income } } = await import("../src/order-report/layout.js");
  const { buyer, quoteFor, cost, items, token } = await priceFixture(app);
  const q = await quoteFor({ choice: "ordinary", promocode: cost });
  assert.equal(q.totalKop, 149300);
  assert.equal(q.packingKop, 0);
  const draft = await app.prepare({ items, expectedTotal: undefined, ...consent(q), promocode: cost }, undefined, buyer);
  const { ref, receipt } = await draft.submit();
  const order = await app.strapi.db.query("api::order.order").findOne({ where: { id: Number(receipt.transaction_id) } });
  await marker(order, "💳");
  app.strapi.config.set("customer-account.percentEnabled", false);
  await app.f.updateOrder(order, { department: "Warehouse 21" });
  const { body } = await app.post("query", {
    ref, sessionVersion: buyer.sessionVersion, kind: "detail", customerSessionDigest: buyer.sessionDigest,
  }, token);
  assert.equal(body.contentRevision, 2);
  assert.deepEqual(amounts(body.money), [149300, 149300, 0, 149300, 0, 0]);
  assert.deepEqual((await draft.submit()).receipt, receipt);
  const sheet = createPricedSheet(app.strapi);
  await syncOrderToSheet(app.strapi, sheet.client, order.id);
  assert.deepEqual(["G", "AG", "AA", "AE"].map((column) => sheet.cell(income, column + "2")), [1493, 0, "sale-v1:2", 1493]);
});

test("a missing versioned sale cannot fall back to legacy payment or dispatch", async () => {
  const { SHIPPED } = await import("./order-fixtures.mjs");
  const { order } = await saleFixture(app, true);
  await app.strapi.db.query("api::order-pricing.order-pricing").deleteMany({ where: { orderDocumentId: order.documentId } });
  assert.notEqual((await marker(order, "💳")).outcome, "payment");
  await assert.rejects(app.f.updateOrder(order, { orderStatus: SHIPPED }), /agreed order price|review.*manager/i);
  assert.equal((await ledger(order)).length, 0);
});

for (const decision of ["accept", "cancel"]) {
  test("delivery loss before a first agreement uses a single approved row through " + decision, async () => {
    const { syncOrderToSheet, ensureLayout } = await import("../src/order-report/sheet-sync.js");
    const { createPricedSheet } = await import("./support/priced-sheet.mjs");
    const { SHEET: { income, positions } } = await import("../src/order-report/layout.js");
    const { order, record, read, split, decide } = await (await packingBasket(app)).reserve();
    const sheet = createPricedSheet(app.strapi);
    const sync = () => syncOrderToSheet(app.strapi, sheet.client, order.id);
    const cells = (...columns) => columns.map((col) => sheet.cell(income, col + "2"));
    await record(1, split);
    const { proposal } = await read();
    assert.equal((await sync()).income, "deferred");
    assert.equal(sheet.calls.length, 0);
    await marker(order, "↩️ 180");
    app.strapi.config.set("order-report.pricingLayout", "");
    await assert.rejects(sync(), { code: "REPORT_LAYOUT" });
    assert.equal(sheet.writes().length, 0);
    app.strapi.config.set("order-report.pricingLayout", sheet.approval);
    await ensureLayout(sheet.client);
    const lossHeading = sheet.cell(income, "Y1");
    sheet.setCell(income, "Y1", sheet.cell(income, "AG1"));
    await assert.rejects(sync(), { code: "REPORT_LAYOUT" });
    await assert.rejects(ensureLayout(sheet.client), /Y1/);
    assert.equal(sheet.writes().length, 0);
    sheet.setCell(income, "Y1", lossHeading);
    assert.equal((await sync()).income, "created");
    assert.deepEqual(cells("B", "P", "Y"), [order.id, order.documentId, 180]);
    assert.deepEqual(sheet.rowValues(income, 2).filter((value) => value !== undefined),
      [sheet.cell(income, "A2"), order.id, order.documentId, 180]);
    assert.equal(sheet.rowsOf(positions).length, 1);
    assert.equal((await sync()).income, "unchanged");
    await marker(order, "↩️ ні");
    assert.equal((await sync()).income, "updated");
    assert.equal(sheet.cell(income, "Y2"), undefined);
    await marker(order, "↩️ 75");
    await sync();
    assert.equal((await decide(proposal, decision)).status, 200);
    assert.equal((await sync()).income, "updated");
    assert.equal(sheet.rowsOf(income).length, 2);
    assert.deepEqual(cells("G", "Y", "Z", "AB", "AG"), decision === "accept"
      ? [835, 75, 35, 0, 35] : [undefined, 75, 35, -35, undefined]);
    assert.equal((await sync()).income, "unchanged");
  });
}

test("835 across all views from one split quantity and two actual fees", async () => {
  const { buildReportAmounts } = await import("../src/order-report/model.js");
  const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
  const { parseRange } = await import("./support/fake-sheet.mjs");
  const { createPricedSheet } = await import("./support/priced-sheet.mjs");
  const { SHEET: { income, positions } } = await import("../src/order-report/layout.js");
  const { read, staff, record, split, decide, draft, receipt, current, snapshot, coal } = await (await packingBasket(app)).reserve();
  assert.equal(receipt.totalKop, 82000);
  await record(1, split);
  assert.equal((await decide((await read()).proposal)).status, 200);
  await staff("checkContents", (await read()).revision);
  const order = await current();
  const sale = await snapshot(order.contentRevision);
  const paid = await staff("payment", order.revision, { amountKop: 83500 });
  assert.equal(paid.packingCostKop, 3500);
  assert.equal(paid.money.totalKop, 83500);
  assert.deepEqual((await read()).money, paid.money);
  const entries = await ledger(order);
  const report = buildReportAmounts(order, sale, split, entries);
  assert.equal(report.revenueKop, 83500);
  assert.equal(report.netKop, 0);
  assert.equal(report.goodsCostKop, 80000);
  assert.equal(report.packingCostKop, 3500);
  assert.deepEqual(buildReportAmounts(order, sale, [split[0]], entries), {
    revenueKop: 32000, goodsCostKop: 30000, packingCostKop: 2000, netKop: 0,
  });
  const sheet = createPricedSheet(app.strapi);
  const sync = () => syncOrderToSheet(app.strapi, sheet.client, order.id);
  const cells = (...cols) => cols.map((col) => sheet.cell(income, col + "2"));
  await app.f.products().where({ document_id: coal.documentId }).update({ purchase_price: 123.45 });
  const checked = await current();
  assert.equal(checked.checkedRevision, checked.contentRevision);
  const stale = ++messageId;
  await marker(order, "↩️ 180");
  assert.equal((await marker(order, "↩️ 230", stale)).outcome, "stale");
  const marked = await current();
  for (const key of ["revision", "contentRevision", "checkedRevision", "checkedAt", "checkedBy", "updatedAt"]) {
    assert.equal(marked[key], checked[key], key);
  }
  await sync();
  assert.deepEqual(cells("G", "Y", "AG", "Z", "AB", "AE"), [835, 180, 35, 35, 0, 835]);
  const written = new Set();
  for (const { range } of sheet.writes()[0].data) {
    const { sheet: tab, startColumn, endColumn } = parseRange(range);
    if (tab !== income) continue;
    for (let col = startColumn; col <= endColumn; col++) {
      assert.ok(!written.has(col), range);
      written.add(col);
    }
  }
  assert.equal((await sync()).income, "unchanged");
  const row = sheet.findRow(positions, "M", order.documentId + ":" + split[0].allocations[0].lineId);
  assert.deepEqual(["F", "N", "O", "J"].map((col) => sheet.cell(positions, col + row)), [2, 300, 600, 0]);
  const packingRow = sheet.findRow(positions, "M", order.documentId + ":packing");
  assert.deepEqual(["F", "N", "O"].map((col) => sheet.cell(positions, col + packingRow)), [1, 35, 35]);
  for (const [amountKop, packingKop] of [[5123, 1500], [1501, 501]]) {
    await staff("refund", (await read()).revision, { amountKop, packingKop });
  }
  assert.equal((await read()).money.netReceivedKop, 76876);
  await sync();
  assert.deepEqual(cells("G", "Y", "AG", "Z", "X", "AB", "AC", "AD", "AE"), [835, 180, 35, 35, 66.24, -66.24, 46.23, 20.01, 835]);
  sheet.setCell(income, "J2", 121);
  await marker(order, "↩️ ні");
  await sync();
  assert.deepEqual(cells("Y", "AG", "J", "AB"), [undefined, 35, 121, -66.24]);
  assert.deepEqual(sheet.writes().at(-1).data.map(({ range }) => range), ["'" + income + "'!Y2:Y2"]);
  assert.equal((await sync()).income, "unchanged");
  assert.deepEqual((await draft.submit()).receipt, receipt);
});

for (const [scenario, value] of [
  ["split", 835], ["lower", 815], ["same", 820], ["free", 800], ["unknown", 200],
  ["ordinary", 200], ["edit before claim", 835],
]) {
  test("first settled purchase uses only agreed terms across two devices: " + scenario, async () => {
    const { LIMIT } = await import("../src/customer-account/types.js");
    await app.strapi.db.query(LIMIT).deleteMany({ where: {} });
    const { order, buyer, ref, token, receipt, read, record, one, split, decide, staff, draft } =
      await (await packingBasket(app, { floor: scenario === "ordinary", unknown: scenario === "unknown" })).reserve();
    const { purchaseId } = receipt;
    const claim = (actor, actionId) => app.post("action", {
      customerSessionDigest: actor.sessionDigest,
      command: { kind: "claimPurchase", ref, purchaseId, actionId, sessionVersion: actor.sessionVersion },
    }, token);
    assert.equal((await read()).settledPurchase, undefined);
    assert.equal((await claim(buyer, "waiting-sale")).status, 403);
    const fee = { lower: 1500, same: 2000, free: 0, unknown: 0, ordinary: 2000 }[scenario];
    await record(1, fee === undefined ? split : one(fee));
    const { proposal } = await read();
    if (proposal) {
      assert.equal((await claim(buyer, "not-agreed")).status, 403);
      assert.equal((await read()).settledPurchase, undefined);
      assert.equal((await decide(proposal, scenario === "ordinary" ? "ordinary" : "accept")).status, 200);
    }
    await staff("checkContents", (await read()).revision);
    const amend = async (claimed = false) => {
      await record((await read()).revision, [split[0], { ...split[1], costKop: 1501 }]);
      assert.deepEqual((await read()).settledPurchase, claimed ? { purchaseId, claimed, sessionVersion: buyer.sessionVersion } : undefined);
      assert.equal((await decide((await read()).proposal)).status, 200);
      await staff("checkContents", (await read()).revision);
      assert.equal((await read()).money.totalKop, 83501);
    };
    if (scenario === "edit before claim") await amend();
    assert.deepEqual((await read()).settledPurchase, { purchaseId, claimed: false, sessionVersion: buyer.sessionVersion });
    const sessionDigest = await app.login(buyer.email);
    const { sessionVersion } = (await app.request("profile/read", {}, { sessionDigest })).body;
    const devices = [buyer, { sessionDigest, sessionVersion }];
    const ids = ["claim-from-browser", "claim-from-phone"];
    assert.equal((await claim({ ...buyer, sessionVersion: "expired" }, ids[0])).status, 403);
    assert.equal((await claim(await app.buyer(draft.checkout.phone), ids[0])).status, 403);
    const results = await Promise.all(devices.map((actor, i) => claim(actor, ids[i])));
    assert.deepEqual(results.map(({ body }) => body.purchase).sort(), [false, true]);
    const index = results.findIndex(({ body }) => body.purchase);
    const won = results[index].body;
    assert.deepEqual(results[1 - index].body, { purchase: false });
    assert.deepEqual(won.receipt, {
      transaction_id: purchaseId, currency: "UAH", value,
      items: receipt.items.map((item) => scenario === "ordinary" ? { ...item, price: 200 } : item),
    });
    assert.deepEqual((await read()).settledPurchase, { purchaseId, claimed: true, sessionVersion: buyer.sessionVersion });
    if (scenario === "split") {
      await amend(true);
      const move = async (kind, amountKop, packingKop) => staff(kind, (await read()).revision, { amountKop, packingKop });
      await move("payment", 83501);
      await move("refund", 5123, 1500);
      await move("refund", 78378, 2001);
      const events = (await ledger(order)).filter((e) => e.kind === "refund").map((e) => e.details.commerce);
      assert.deepEqual(events.map((event) => [event.transaction_id, event.value]), [[purchaseId, 51.23], [purchaseId, 783.78]]);
      assert.notEqual(events[0].event_id, events[1].event_id);
      const { money } = await read();
      assert.deepEqual([money.refundedGoodsKop, money.refundedPackingKop, money.collectibleKop], [80000, 3501, 0]);
    }
    assert.deepEqual((await claim(devices[index], ids[index])).body, won);
    assert.deepEqual((await claim(devices[1 - index], ids[index])).body, { purchase: false });
    assert.deepEqual((await claim(buyer, "after-amendment")).body, { purchase: false });
    assert.deepEqual((await draft.submit()).receipt, receipt);
  });
}

for (const granted of [true, false]) {
  test("a pending increase and cancellation preserve only a committed purchase grant: " + granted, async () => {
    const { ACTION } = await import("../src/order-portal/types.js");
    const { revokeSession } = await import("../src/customer-account/sessions.js");
    const { buyer, ref, token, receipt, read, record, one, split, decide, draft, documentId } =
      await (await packingBasket(app)).reserve();
    const { purchaseId } = receipt;
    const command = { kind: "claimPurchase", ref, purchaseId, sessionVersion: buyer.sessionVersion, actionId: "lost-response" };
    const claim = (fields, actor = buyer, guest = draft.guest) => app.post("action", {
      sessionDigest: guest, customerSessionDigest: actor.sessionDigest, command: { ...command, ...fields },
    }, token);
    await record(1, split);
    assert.equal((await decide((await read()).proposal)).status, 200);
    const expected = { purchase: true, receipt: { transaction_id: purchaseId, currency: "UAH", value: 835, items: receipt.items } };
    if (granted) assert.deepEqual((await claim()).body, expected);
    await record((await read()).revision, one(4500));
    const pending = await read();
    assert.equal(pending.proposal.totalKop, 84500);
    const verify = async (detail) => {
      const retry = await claim();
      if (granted) assert.deepEqual(retry.body, expected);
      else assert.equal(retry.status, 403);
      assert.deepEqual(detail.settledPurchase, granted ? { purchaseId, claimed: true, sessionVersion: buyer.sessionVersion } : undefined);
      for (const other of [await claim({ actionId: "other-action" }), await claim({}, buyer, "0".repeat(64))]) {
        if (granted) assert.deepEqual(other.body, { purchase: false });
        else assert.equal(other.status, 403);
      }
      assert.equal((await claim({ purchaseId: "x".repeat(43) })).status, 403);
      assert.equal((await claim({ sessionVersion: "expired" })).status, 403);
    };
    await verify(pending);
    assert.equal((await decide(pending.proposal, "cancel")).status, 200);
    await verify(await read());
    const other = await app.buyer(draft.checkout.phone);
    assert.equal((await claim({ sessionVersion: other.sessionVersion }, other)).status, 403);
    const actions = await app.strapi.db.query(ACTION).findMany({ where: { orderDocumentId: documentId } });
    assert.equal(actions.filter(({ outcome }) => outcome.event === "purchase").length, Number(granted));
    assert.deepEqual((await draft.submit()).receipt, receipt);
    await revokeSession(app.strapi, buyer.sessionDigest);
    assert.equal((await claim()).status, 403);
  });
}

for (const scenario of ["pending", "cancelled", "replay"]) {
  test("an immediate purchase accepts only a committed grant after a change: " + scenario, async () => {
    const { CANCELLED } = await import("./order-fixtures.mjs");
    const { order, draft, token, buyer, q, coal, propose } = await saleFixture(app, true);
    const { ref, receipt } = await draft.submit();
    const claim = () => app.post("action", {
      sessionDigest: draft.guest, customerSessionDigest: buyer.sessionDigest,
      command: { kind: "claimPurchase", ref, purchaseId: receipt.purchaseId, actionId: "immediate-claim", sessionVersion: buyer.sessionVersion },
    }, token);
    if (scenario === "replay") assert.deepEqual((await claim()).body, { purchase: true });
    const position = q.lines.find((line) => line.compositeId === coal.compositeId).lineId;
    assert.ok((await propose("remove", [{ position, quantity: 1 }], "client_refused")).proposal);
    if (scenario === "pending") return assert.equal((await claim()).status, 403);
    if (scenario === "replay") assert.deepEqual((await claim()).body, { purchase: true });
    await app.f.updateOrder(order, { orderStatus: CANCELLED });
    if (scenario === "replay") assert.deepEqual((await claim()).body, { purchase: true });
    else assert.equal((await claim()).status, 403);
  });
}

test("a purchase replay after an item edit needs both ownership bindings and keeps the first basket", async () => {
  const { PRICING } = await import("../src/customer-account/types.js");
  const { changeOrderItems } = await import("../src/api/order/utils/order-item-changes.js");
  const { buyer, ref, token, receipt, read, record, one, split, decide, id, documentId } = await (await packingBasket(app)).reserve();
  const claim = () => app.post("action", {
    customerSessionDigest: buyer.sessionDigest,
    command: { kind: "claimPurchase", ref, purchaseId: receipt.purchaseId, actionId: "original-action", sessionVersion: buyer.sessionVersion },
  }, token);
  await record(1, one(1500));
  const original = await claim();
  assert.equal(original.body.receipt.value, 815);
  const { proposal } = await changeOrderItems(app.strapi, id, {
    kind: "remove", reason: "client_refused", lines: [{ position: split[0].allocations[0].lineId, quantity: 1 }],
  });
  assert.equal((await decide(proposal)).status, 200);
  const detail = await read();
  assert.equal(detail.money.goodsKop, 50000);
  assert.equal(detail.money.packingState, "estimated");
  assert.deepEqual((await claim()).body, original.body);
  assert.equal(detail.settledPurchase?.claimed, true);
  const prices = app.strapi.db.query(PRICING);
  for (const contentRevision of [1, detail.contentRevision]) {
    const { id, privateTerms } = await prices.findOne({ where: { orderDocumentId: documentId, contentRevision } });
    await prices.update({ where: { id }, data: { privateTerms: { ...privateTerms, ownerKey: "changed" } } });
    assert.equal((await claim()).status, 403);
    assert.equal((await read()).settledPurchase, undefined);
    await prices.update({ where: { id }, data: { privateTerms } });
  }
  assert.deepEqual((await claim()).body, original.body);
});

test("a previously approved priced layout cannot write until the new headings and fingerprint agree", async () => {
  const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
  const { createPricedSheet } = await import("./support/priced-sheet.mjs");
  const { SHEET, PRICING_HEADERS, quoteSheet, layoutFingerprint } = await import("../src/order-report/layout.js");
  const { strapi } = app;
  const { order } = await saleFixture(app, true);
  const sheet = createPricedSheet(strapi);
  const sync = () => syncOrderToSheet(strapi, sheet.client, order.id);
  const old = {
    W: "Каса за отримані посилки, грн", AB: "Дохід після пакування та повернень, грн",
    AE: "Отримано платежів, грн", AF: "Повернено різницю після зміни замовлення, грн",
  };
  const replace = (titles) => {
    for (const col of Object.keys(old)) sheet.setCell(SHEET.income, col + "1", titles[col]);
  };
  replace(old);
  const ranges = Object.values(SHEET).map((tab, i) => quoteSheet(tab) + "!A1:" + ["AG", "P", "K"][i] + "1");
  const prior = layoutFingerprint(await sheet.client.batchGet(ranges), await sheet.client.batchGet(ranges, { render: "FORMULA" }));
  strapi.config.set("order-report.pricingLayout", prior);
  await assert.rejects(sync(), { code: "REPORT_LAYOUT" });
  assert.equal(sheet.writes().length, 0);
  replace(PRICING_HEADERS[SHEET.income]);
  await assert.rejects(sync(), { code: "REPORT_LAYOUT" });
  assert.equal(sheet.writes().length, 0);
  strapi.config.set("order-report.pricingLayout", sheet.approval);
  assert.equal((await sync()).income, "created");
  const product = await app.f.catalog.coal(10);
  const legacy = await app.f.createOrder([{ compositeId: product.compositeId, quantity: 1 }]);
  assert.equal((await syncOrderToSheet(strapi, sheet.client, legacy.id)).income, "created");
  assert.equal(sheet.cell(SHEET.income, "W1"), PRICING_HEADERS[SHEET.income].W);
});

test("loss and packing require independent approved columns and a fresh cash formula", async () => {
  const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
  const { createPricedSheet } = await import("./support/priced-sheet.mjs");
  const { SHEET: { income } } = await import("../src/order-report/layout.js");
  const { order } = await saleFixture(app, "cost");
  const sheet = createPricedSheet(app.strapi);
  const sync = () => syncOrderToSheet(app.strapi, sheet.client, order.id);
  assert.equal((await sync()).income, "created");
  const writes = sheet.writes().length;
  await marker(order, "↩️ 180");
  const refuse = async () => {
    await assert.rejects(sync(), { code: "REPORT_LAYOUT" });
    assert.equal(sheet.writes().length, writes);
  };
  const approved = sheet.formulas[income].N;
  sheet.formulas[income].N = '=ARRAYFORMULA(IF(I2:I="Частково",W2:W,IF(I2:I="Так",AB2:AB,0)))';
  await refuse();
  sheet.formulas[income].N = approved;
  const charge = sheet.cell(income, "AG1");
  sheet.setCell(income, "AG1", "Notes");
  await refuse();
  sheet.setCell(income, "AG1", charge);
  sheet.sheets.get(income).columnCount = 32;
  await refuse();
  sheet.sheets.get(income).columnCount = 33;
  sheet.setCell(income, "Y1", charge);
  await refuse();
  const product = await app.f.catalog.coal(10);
  const legacy = await app.f.createOrder([{ compositeId: product.compositeId, quantity: 1 }]);
  await assert.rejects(syncOrderToSheet(app.strapi, sheet.client, legacy.id), /Y1/);
  assert.equal(sheet.writes().length, writes);
});

async function splitReport() {
  const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
  const { createPricedSheet } = await import("./support/priced-sheet.mjs");
  const { SHEET: { income } } = await import("../src/order-report/layout.js");
  const { order, record, split, decide, read, staff } = await (await packingBasket(app)).reserve();
  await record(1, split);
  assert.equal((await decide((await read()).proposal)).status, 200);
  const sheet = createPricedSheet(app.strapi);
  const sync = (target) => syncOrderToSheet(app.strapi, sheet.client, target.id);
  return { order, read, staff, sheet, income, sync };
}

test("a legacy loss follows its sorted row without changing frozen cash or the priced order", async () => {
  const { PAID } = await import("../src/order-report/model.js");
  const { order, sheet, income, sync } = await splitReport();
  const product = await app.f.catalog.coal(10);
  const legacy = await app.f.createOrder([{ compositeId: product.compositeId, quantity: 1 }]);
  await marker(legacy, "↩️ 180");
  await marker(order, "↩️ 225");
  assert.equal((await sync(legacy)).income, "created");
  assert.equal((await sync(order)).income, "created");
  assert.equal(sheet.cell(income, "Y2"), 180);
  for (const [cell, value] of [["I2", PAID.partial], ["T2", PAID.partial], ["W2", 17.85], ["J2", 101.13], ["M2", "Keep note"]]) {
    sheet.setCell(income, cell, value);
  }
  sheet.sortRows(income, (a, b) => a[1] - b[1]);
  assert.equal(sheet.findRow(income, "B", legacy.id), 3);
  await marker(legacy, "↩️ 221");
  assert.equal((await sync(legacy)).income, "updated");
  assert.equal((await sync(legacy)).income, "unchanged");
  assert.deepEqual(sheet.rowsOf(income).slice(1).map((row) => row[1]), [order.id, legacy.id]);
  assert.deepEqual(["Y3", "W3", "J3", "M3"].map((cell) => sheet.cell(income, cell)), [221, 17.85, 101.13, "Keep note"]);
  assert.deepEqual(["G2", "AG2", "Y2"].map((cell) => sheet.cell(income, cell)), [835, 35, 225]);
});

test("nightly reconciliation repairs a priced row once when only the delivery loss changed recently", async () => {
  const { reconcileOrders } = await import("../src/order-report/reconcile.js");
  const { order, staff, read, sheet, income, sync } = await splitReport();
  await staff("checkContents", (await read()).revision);
  await staff("payment", (await read()).revision, { amountKop: 83500 });
  await staff("refund", (await read()).revision, { amountKop: 4050, packingKop: 1100 });
  await marker(order, "↩️ 315");
  assert.equal((await sync(order)).income, "created");
  await marker(order, "↩️ ні");

  const now = new Date();
  now.setUTCFullYear(now.getUTCFullYear() + 2);
  const nightly = () => reconcileOrders(app.strapi, { now, client: sheet.client, pauseMs: 0 });
  assert.equal((await nightly()).total, 0);
  assert.equal(sheet.cell(income, "Y2"), 315);
  await app.f.orders().where({ id: order.id }).update({ delivery_loss_changed_at: now });
  const writes = sheet.writes().length;
  const repaired = await nightly();
  assert.deepEqual([repaired.total, repaired.synced, repaired.failed], [1, 1, 0]);
  assert.equal(sheet.cell(income, "Y2"), undefined);
  assert.deepEqual(sheet.writes().at(-1).data.map(({ range }) => range), ["'" + income + "'!Y2:Y2"]);
  const replay = await nightly();
  assert.deepEqual([replay.total, replay.unchanged, replay.failed], [1, 1, 0]);
  assert.equal(sheet.writes().length, writes + 1);
  assert.deepEqual(["G2", "AG2", "Z2", "X2", "AB2", "AC2", "AD2", "AE2", "AF2"].map((cell) => sheet.cell(income, cell)),
    [835, 35, 35, 40.5, -40.5, 29.5, 11, 835, 0]);
});

test("a rolled-back late purchase claim leaves the same checkout eligible for retry", async () => {
  const { ACTION } = await import("../src/order-portal/types.js");
  const { executeOrderAction } = await import("../src/order-portal/commands.js");
  const { strapi } = app;
  const { buyer, ref, receipt, record, one, read } = await (await packingBasket(app)).reserve();
  await record(1, one(1504));
  const command = { kind: "claimPurchase", ref, purchaseId: receipt.purchaseId, sessionVersion: buyer.sessionVersion, actionId: "retry-claim" };
  const claim = () => executeOrderAction(strapi, { customerSessionDigest: buyer.sessionDigest }, command);
  const stop = strapi.db.lifecycles.subscribe({ models: [ACTION], afterCreate() { throw new Error("rollback"); } });
  try {
    await assert.rejects(claim(), /rollback/);
  } finally {
    stop();
  }
  assert.equal((await read()).settledPurchase.claimed, false);
  const result = await claim();
  assert.equal(result.receipt.value, 815.04);
  assert.deepEqual(await claim(), result);
  assert.equal((await read()).settledPurchase.claimed, true);
});

for (const paidBy of ["store", "carrier"]) {
  test("a regular parcel costs the store but only the mixed parcel can be charged: " + paidBy, async () => {
    const { syncOrderToSheet } = await import("../src/order-report/sheet-sync.js");
    const { createPricedSheet } = await import("./support/priced-sheet.mjs");
    const { SHEET: { income } } = await import("../src/order-report/layout.js");
    const { buyer, token, rule, accessory, quoteFor, items, promo, coal, pod, other } = await priceFixture(app);
    await rule("at_cost", [{ documentId: accessory.documentId, name: "accessory" }]);
    const quote = await quoteFor({ promocode: promo });
    assert.equal(quote.goodsKop, 132350);
    const draft = await app.prepare({ items, expectedTotal: undefined, ...consent(quote), promocode: promo }, undefined, buyer);
    const { ref, receipt } = await draft.submit();
    const order = await app.strapi.db.query("api::order.order").findOne({ where: { id: Number(receipt.transaction_id) } });
    const line = ({ compositeId }) => portion(quote.lines.find((item) => item.compositeId === compositeId).lineId);
    const { proposalId, revision } = await app.staff("order-money", {
      documentId: order.documentId, expectedRevision: 1, actionId: "pack-mixed", kind: "recordPacking",
      parcels: [pack("regular", 1000, [line(coal)]), pack("mixed", 1321, [line(coal), line(other), line(pod)], paidBy)],
    });
    const result = await app.post("action", {
      customerSessionDigest: buyer.sessionDigest, command: {
        kind: "decideProposal", ref, sessionVersion: buyer.sessionVersion, expectedRevision: revision, proposalId, decision: "accept",
      },
    }, token);
    assert.equal(result.status, 200);
    const staff = await app.staff("order-money", { documentId: order.documentId });
    const fee = paidBy === "store" ? 1321 : 0;
    assert.equal(staff.packingCostKop, 1000 + fee);
    assert.equal(staff.money.totalKop, 132350 + fee);
    assert.deepEqual(staff.money, result.body.view.money);
    const sheet = createPricedSheet(app.strapi);
    await syncOrderToSheet(app.strapi, sheet.client, order.id);
    assert.deepEqual(["G", "AG", "Z", "AB"].map((col) => sheet.cell(income, col + "2")),
      [(132350 + fee) / 100, fee / 100, (1000 + fee) / 100, 241.5]);
    assert.deepEqual((await draft.submit()).receipt, receipt);
  });
}
