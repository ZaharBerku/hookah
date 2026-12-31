import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { orderPatch } from "../src/admin/order-form.mjs";
import { ORDER_CHANGE_UID, ORDER_COMMENT_UID } from "../src/api/order/utils/order-domain.js";
import { claimDelivery } from "../src/order-telegram/delivery.js";
import { CANCELLED, CONFIRMED, DONE, ORDER_UID, PROCESSING, SHIPPED } from "./order-fixtures.mjs";
import { portalApp, SCOPES } from "./support/portal.mjs";
import { adminClient } from "./support/strapi.mjs";

const collection = "/content-manager/collection-types/";
const orders = collection + ORDER_UID;
const recipient = { name: "Other", lastName: "Recipient", phone: "+380 96 123 45 67" };
const comment = "Call the recipient at the side entrance";
const serviceFields = [
  "notifyDelivery", "notifyClaimedAt", "termsSnapshot", "promocodeSnapshot", "contentRevision", "idempotencyKey", "requestHash",
  "takenAt", "takenBy", "checkedRevision", "checkedBy", "checkedAt", "promoTerms",
];
const statusFields = new Set([
  "id", "documentId", "orderStatus", "revision", "status", "createdAt", "updatedAt", "publishedAt",
  "createdBy", "updatedBy", "locale", "localizations",
]);

let app, clerk, manager;
const permission = (subject, action, fields, conditions = []) => ({
  subject, action: "plugin::content-manager.explorer." + action, properties: fields ? { fields } : {}, conditions,
});

async function staff(name, permissions) {
  const roles = app.strapi.service("admin::role");
  const role = await roles.create({ name, description: "" });
  await roles.assignPermissions(role.id, permissions);
  return adminClient(app.strapi, app.url, { role: role.id });
}

before(async () => {
  app = await portalApp("order_editor_permissions");
  manager = await adminClient(app.strapi, app.url);
  clerk = await staff("Status editor", [
    permission(ORDER_UID, "read", ["orderStatus"]),
    permission(ORDER_UID, "update", ["orderStatus"]),
    permission(ORDER_COMMENT_UID, "read", ["order"]),
    permission(ORDER_CHANGE_UID, "read", ["order"]),
  ]);
});
after(() => app?.stop());

async function checkout() {
  const attempt = await app.prepare({
    otherRecipient: recipient, comment, paymentMethod: "transfer",
    terms: { accepted: true, locale: "uk", revision: "shop-terms" },
  });
  const saved = await attempt.submit();
  const id = Number(saved.receipt.transaction_id);
  const row = await app.f.orderRow({ id });
  return { id, documentId: row.document_id, phone: attempt.checkout.phone };
}

async function request(client, method, path, body) {
  const response = await client(method, path, body);
  assert.equal(response.status, 200, path);
  return response.body;
}

function assertStatusOnly(row, status, revision, editor = false) {
  assert.equal(row.orderStatus, status);
  assert.equal(row.revision, revision);
  assert.deepEqual(Object.keys(row).filter((key) => !statusFields.has(key) && !(editor && key === "statusToken")), []);
}

test("the order editor only projects the proposal state for staff with access to the items and status", async () => {
  const { changeOrderItems } = await import("../src/api/order/utils/order-item-changes.js");
  const { priceFixture, consent } = await import("./support/customer-pricing.mjs");
  const { buyer, items, quoteFor } = await priceFixture(app);
  const draft = await app.prepare({ items, expectedTotal: undefined, ...consent(await quoteFor()) }, undefined, buyer);
  const id = Number((await draft.submit()).receipt.transaction_id);
  const row = await app.f.orderRow({ id });
  const path = orders + "/" + row.document_id;
  const { proposal } = await changeOrderItems(app.strapi, id, {
    kind: "remove", lines: [{ position: 1, quantity: 1 }], reason: "client_refused",
  });
  const { data } = await request(manager, "GET", path);
  assert.equal(data.proposalState, "pending");
  assert.equal(JSON.stringify(data).includes(proposal.proposalId), false);
  assert.doesNotMatch(JSON.stringify(data), /privateTerms|purchasePrice/);
  const initial = (await request(clerk, "GET", path)).data;
  assertStatusOnly(initial, PROCESSING, 2, true);
  const confirmed = (await request(clerk, "PUT", path, orderPatch(initial, { orderStatus: CONFIRMED }, initial))).data;
  assertStatusOnly(confirmed, CONFIRMED, 3, true);
  for (const [editor, orderStatus] of [[clerk, SHIPPED], [manager, DONE]]) {
    const current = (await request(editor, "GET", path)).data;
    const response = await editor("PUT", path, orderPatch(current, { orderStatus }, current));
    assert.equal(response.status, 400);
    assert.match(response.body.error.message, /review.*manager/i);
    assert.doesNotMatch(JSON.stringify(response.body), /contact|proposal|totalKop|privateTerms|Buyer|phone|customerId/i);
    assertStatusOnly((await request(clerk, "GET", path)).data, CONFIRMED, 3, true);
  }
  assert.equal((await request(manager, "GET", path)).data.proposalState, "pending");
  await app.f.updateOrder({ id, documentId: row.document_id }, { orderStatus: CANCELLED });
  assert.equal((await request(manager, "GET", path)).data.proposalState, "superseded");
});

test("the order editor shows unresolved shortages only to staff with item and status access", async () => {
  const { orderMessage, orderTranslations } = createRequire(import.meta.url)("../src/admin/order-translations.js");
  const { saleFixture } = await import("./support/customer-pricing.mjs");
  const { order, propose, decide, accept, read } = await saleFixture(app, true);
  const path = orders + "/" + order.documentId;
  const itemReader = await staff("Item reader", [permission(ORDER_UID, "read", ["order"])]);
  const remove = (position, reason) => propose("remove", [{ position, quantity: 1 }], reason);
  const check = async (state) => {
    const data = (await request(manager, "GET", path)).data;
    assert.equal(data.proposalState, state);
    const label = orderMessage("proposal." + data.proposalState);
    assert.match(label.defaultMessage, /dispatch.*on hold/i);
    assert.match(orderTranslations.uk[label.id], /відправлення.*бракує товару/iu);
    assert.doesNotMatch(JSON.stringify(data), /proposalId|privateTerms|purchasePrice|"missing"/);
    assert.equal((await request(itemReader, "GET", path)).data.proposalState, undefined);
    const limited = (await request(clerk, "GET", path)).data;
    assertStatusOnly(limited, PROCESSING, data.revision, true);
    const refused = await clerk("PUT", path, orderPatch(limited, { orderStatus: SHIPPED }, limited));
    assert.equal(refused.status, 400);
    assert.doesNotMatch(JSON.stringify(refused.body), /proposal|shortage|missing|declined|accepted|totalKop/i);
    assert.doesNotMatch(JSON.stringify((await read()).body), /proposalState|Shortage|reconcile/);
  };
  const { proposal } = await remove(2, "supplier_out");
  await check("pendingShortage");
  assert.equal((await decide(proposal, "decline")).status, 200);
  await check("declinedShortage");
  await accept((await remove(1, "client_refused")).proposal);
  await check("acceptedShortage");
  await accept((await remove(2, "client_refused")).proposal);
  assert.equal((await request(manager, "GET", path)).data.proposalState, "accepted");
});

test("status-only staff can read, validate and save legacy and portal orders without private fields", async () => {
  const { f, strapi } = app;
  const legacy = await f.createOrder([{ compositeId: (await f.catalog.coal()).compositeId, quantity: 1 }], {
    phoneNumber: "+380 97 000 00 00", address: "Old address", idempotencyKey: "legacy-attempt",
  });
  const portal = await checkout();
  const documentIds = [legacy.documentId, portal.documentId];
  for (const { id } of [legacy, portal]) {
    const { delivery } = await claimDelivery(strapi, id, { owner: "sender", parts: [{ text: "Private post" }] });
    assert.equal(delivery.text, "Private post");
  }
  const list = await request(clerk, "GET", orders);
  const validation = await request(clerk, "POST", orders + "/actions/bulkFindForValidation", { documentIds });
  for (const [documentId, revision] of [[legacy.documentId, null], [portal.documentId, 1]]) {
    const path = orders + "/" + documentId;
    const { data } = await request(clerk, "GET", path);
    const patch = orderPatch(data, { orderStatus: CONFIRMED }, data);
    const saved = await request(clerk, "PUT", path, patch);
    for (const { results } of [list, validation]) {
      assertStatusOnly(results.find((row) => row.documentId === documentId), PROCESSING, revision);
    }
    assertStatusOnly(data, PROCESSING, revision, true);
    assertStatusOnly(saved.data, CONFIRMED, revision === null ? null : 2, true);
    assert.equal((await clerk("PUT", path, patch)).status, 409);
  }
});

test("the manager keeps checkout and billing details while the delivery draft stays with its sender", async () => {
  const { id, documentId, phone } = await checkout();
  const path = orders + "/" + documentId;
  const claim = await claimDelivery(app.strapi, id, { owner: "sender", parts: [{ text: "Private post" }] });
  const { results } = await request(manager, "GET", orders);
  const listed = results.find((row) => row.id === id);
  assert.equal(listed.name, "Buyer");
  assert.deepEqual([...serviceFields, "otherRecipient", "comment"].filter((key) => Object.hasOwn(listed, key)), []);
  const opened = await request(manager, "GET", path);
  const updated = await request(manager, "PUT", path, { name: "Edited", orderRevision: opened.data.revision });
  for (const { data } of [opened, updated]) {
    assert.equal(data.checkoutVersion, 2);
    assert.equal(data.phoneNumber, phone);
    assert.deepEqual(data.otherRecipient, recipient);
    assert.equal(data.comment, comment);
    assert.equal(data.paymentMethod, "transfer");
    assert.equal(data.contactMode, "call");
    assert.deepEqual(serviceFields.filter((key) => Object.hasOwn(data, key)), []);
  }
  assert.equal(updated.data.name, "Edited");
  assert.equal(updated.data.revision, 2);
  assert.equal(claim.delivery.text, "Private post");
  assert.deepEqual(await claimDelivery(app.strapi, id, { owner: "sender" }), claim);
});

test("contact permission is evaluated separately for each order in the same response", async () => {
  const reader = await staff("Own contacts", [
    permission(ORDER_UID, "read", ["orderStatus"]),
    permission(ORDER_UID, "read", undefined, ["admin::is-creator"]),
  ]);
  const { data: user } = await request(reader, "GET", "/admin/users/me");
  const own = await checkout();
  const other = await checkout();
  await app.f.orders().where({ id: own.id }).update({ created_by_id: user.id });
  const owned = await request(reader, "GET", orders + "/" + own.documentId);
  assert.equal(owned.data.phoneNumber, own.phone);
  assert.deepEqual(owned.data.otherRecipient, recipient);
  const { results } = await request(reader, "GET", orders);
  assert.equal(results.find((row) => row.id === own.id).phoneNumber, own.phone);
  assertStatusOnly(results.find((row) => row.id === other.id), PROCESSING, 1);
  assertStatusOnly((await request(reader, "GET", orders + "/" + other.documentId)).data, PROCESSING, 1);
});

test("contact and payment details follow the corresponding read permissions", async () => {
  const { documentId, phone } = await checkout();
  const path = orders + "/" + documentId;
  const phoneReader = await staff("Phone reader", [permission(ORDER_UID, "read", ["phoneNumber"])]);
  const { data: contact } = await request(phoneReader, "GET", path);
  assert.equal(contact.phoneNumber, phone);
  assert.equal(contact.contactMode, "call");
  assert.equal(contact.otherRecipient, undefined);
  assert.equal(contact.comment, undefined);
  assert.equal(contact.paymentMethod, undefined);
  const billing = await staff("Billing reader", [permission(ORDER_UID, "read", ["paid"])]);
  const { data: payment } = await request(billing, "GET", path);
  assert.equal(payment.checkoutVersion, 2);
  assert.equal(payment.paymentMethod, "transfer");
  assert.equal(payment.contactMode, undefined);
  assert.equal(payment.otherRecipient, undefined);
  assert.equal(payment.comment, undefined);
});

test("populating an order from a staff comment respects the order's own field permissions", async () => {
  const { id, documentId } = await checkout();
  const note = await app.strapi.documents(ORDER_COMMENT_UID).create({
    data: { order: documentId, text: "Private staff note" },
  });
  const { results } = await request(clerk, "GET", collection + ORDER_COMMENT_UID);
  const related = results.find((row) => row.order?.id === id);
  assert.equal(related.text, undefined);
  assertStatusOnly(related.order, PROCESSING, 1);
  const existing = await request(clerk, "GET", "/content-manager/relations/" + ORDER_COMMENT_UID + "/" + note.documentId + "/order");
  assert.equal(existing.results[0].documentId, documentId);
  assert.deepEqual(Object.keys(existing.results[0]).filter((key) => !statusFields.has(key)), []);
  const links = await staff("Comment links", [permission(ORDER_COMMENT_UID, "read", ["order"])]);
  const withoutAccess = await request(links, "GET", collection + ORDER_COMMENT_UID);
  assert.deepEqual(withoutAccess.results[0].order, { id, documentId });

  const filtered = await request(manager, "GET", orders + "?filters[comments][order][id][$eq]=" + id);
  const linked = filtered.results[0].comments[0].order;
  assert.equal(linked.documentId, documentId);
  assert.deepEqual(serviceFields.filter((key) => Object.hasOwn(linked, key)), []);
});

test("the native relation picker returns only permitted order fields", async () => {
  const { id } = await checkout();
  const fields = ["orderStatus", "phoneNumber", "otherRecipient", "comment", "notifyDelivery"];
  const query = fields.map((field, index) => "fields[" + index + "]=" + field).join("&");
  const { results } = await request(clerk, "GET", "/content-manager/relations/" + ORDER_COMMENT_UID + "/order?" + query);
  const row = results.find((row) => row.id === id);
  assertStatusOnly(row, PROCESSING, undefined);
});

test("order search only matches fields the role may read across the list", async () => {
  const { id, documentId, phone } = await checkout();
  const path = orders + "/" + documentId;
  const name = "UniqueBuyerSearch";
  await request(manager, "PUT", path, { name, orderRevision: 1 });
  const search = async (staff, value) => (await request(staff, "GET", orders + "?_q=" + encodeURIComponent(value))).results.map((row) => row.id);
  for (const value of [name, phone]) {
    assert.ok((await search(manager, value)).includes(id));
    assert.deepEqual(await search(clerk, value), []);
  }
  assert.deepEqual(await search(manager, comment), []);
  const conditional = await staff("Own names", [
    permission(ORDER_UID, "read", ["orderStatus"]),
    permission(ORDER_UID, "read", undefined, ["admin::is-creator"]),
  ]);
  assert.deepEqual(await search(conditional, name), []);
  assert.ok((await search(clerk, PROCESSING)).includes(id));
});

test("numeric search keeps order number fragments and restricts amount matches to readable fields", async (t) => {
  const number = 7354026;
  await app.f.insertOrder({ id: number, name: "Buyer", status: DONE, order: [], refund_amount: 81293 });
  t.after(() => app.f.orders().where({ id: number }).delete());
  const search = async (actor, text) => (await request(actor, "GET", orders + "?_q=" + text)).results.map((row) => row.id);
  const refunds = await staff("Refund review", [permission(ORDER_UID, "read", ["orderStatus", "refundAmount"])]);
  assert.ok((await search(clerk, "5402")).includes(number));
  assert.ok(!(await search(clerk, "8129")).includes(number));
  assert.ok((await search(refunds, "8129")).includes(number));
});

test("order filters and sort respect visible fields including orders linked to a comment", async () => {
  const { id, documentId } = await checkout();
  const note = await app.strapi.documents(ORDER_COMMENT_UID).create({ data: { order: documentId, text: "Test note" } });
  const comments = collection + ORDER_COMMENT_UID;
  for (const [client, url, field] of [
    [clerk, orders, "name"], [clerk, orders, "phoneNumber"], [manager, orders, "idempotencyKey"],
    [manager, orders, "contactMode"], [clerk, comments, "order.name"],
  ]) {
    const filter = "?filters[$or][0][" + field.replace(".", "][") + "][$eq]=Buyer";
    assert.equal((await client("GET", url + filter)).status, 403, url + filter);
    const unsorted = await request(client, "GET", url);
    assert.deepEqual(await request(client, "GET", url + "?sort=" + field + ":asc"), unsorted, field);
  }
  const permitted = await request(clerk, "GET", orders + "?sort=orderStatus:desc&filters[orderStatus][$eq]=" + encodeURIComponent(PROCESSING));
  assert.ok(permitted.results.some((row) => row.id === id));
  const nested = await request(manager, "GET", comments + "?filters[order][name][$eq]=Buyer");
  assert.ok(nested.results.some((row) => row.id === note.id));
});

test("supplied order relation search uses only readable order fields", async () => {
  const { id, phone } = await checkout();
  const path = "/content-manager/relations/" + ORDER_COMMENT_UID + "/order?_q=" + encodeURIComponent(phone);
  assert.deepEqual((await request(clerk, "GET", path)).results, []);
  assert.ok((await request(manager, "GET", path)).results.some((row) => row.id === id));
});

test("native order lists ignore unreadable defaults and retain allowed sort fields", async () => {
  const first = await app.f.insertOrder({ name: "Alpha", status: PROCESSING });
  const second = await app.f.insertOrder({ name: "Zulu", status: PROCESSING });
  const path = orders + "?filters[id][$gte]=" + first.id;
  const ids = async (client, sort) => (await request(client, "GET", path + sort)).results.map((row) => row.id);
  const unsorted = await ids(clerk, "");
  assert.equal(unsorted.length, 2);
  for (const sort of ["name:ASC", "name:DESC"]) assert.deepEqual(await ids(clerk, "&sort=" + sort), unsorted);
  for (const sort of ["sort=name:ASC,id:DESC", "sort[0]=name:ASC&sort[1]=id:DESC", "sort[name]=ASC&sort[id]=DESC"]) {
    assert.deepEqual(await ids(clerk, "&" + sort), [second.id, first.id]);
    assert.deepEqual(await ids(manager, "&" + sort), [first.id, second.id]);
  }
});

for (const [model, sort] of [[ORDER_COMMENT_UID, "sentAt:DESC"], [ORDER_CHANGE_UID, "changedAt:DESC"]]) {
  test("native related list ignores the unreadable default " + sort, async () => {
    const { documentId } = await checkout();
    const entry = await app.strapi.documents(model).create({ data: { order: documentId } });
    const path = collection + model + "?filters[id][$eq]=" + entry.id;
    const original = await request(clerk, "GET", path);
    assert.equal(original.results[0].order.documentId, documentId);
    for (const clause of ["sort=" + sort, "sort=order.name:asc", "sort[order][name]=asc"]) {
      assert.deepEqual(await request(clerk, "GET", path + "&" + clause), original);
    }
  });
}

test("native author filters require permission to read admin users", async () => {
  const reader = await staff("Order authors", [
    permission(ORDER_UID, "read", ["orderStatus"]),
    { action: "admin::users.read", subject: null, properties: {}, conditions: [] },
  ]);
  const { data: user } = await request(reader, "GET", "/admin/users/me");
  const created = await app.f.insertOrder({ status: PROCESSING, created_by_id: user.id });
  const updated = await app.f.insertOrder({ status: PROCESSING, updated_by_id: user.id });
  for (const [field, match] of [["createdBy", created], ["updatedBy", updated]]) {
    const path = orders + "?filters[$and][0][" + field + "][id][$eq]=" + user.id;
    for (const client of [manager, reader]) {
      assert.deepEqual((await request(client, "GET", path)).results.map((row) => row.id), [match.id]);
    }
    assert.equal((await clerk("GET", path)).status, 403);
  }
});

test("status-only native editor saves twice with a fresh version and rejects a stale form", async () => {
  const { loadNativeFormTransforms } = await import("./support/admin-form.mjs");
  const { SHIPPED } = await import("./order-fixtures.mjs");
  const { transformDocument, handleInvisibleAttributes } = loadNativeFormTransforms();
  const { contentTypes, components } = (await request(clerk, "GET", "/content-manager/init")).data;
  const schema = contentTypes.find((type) => type.uid === ORDER_UID);
  const parts = Object.fromEntries(components.map((type) => [type.uid, type]));
  const product = await app.f.catalog.coal(10);
  const items = [{ compositeId: product.compositeId, quantity: 1 }];
  const old = await app.f.createOrder(items);
  const attempt = await app.prepare({ items });
  const saved = await attempt.submit();
  const current = await app.f.orderRow({ id: Number(saved.receipt.transaction_id) });
  for (const documentId of [old.documentId, current.document_id]) {
    const path = orders + "/" + documentId;
    const load = async () => {
      const doc = (await request(clerk, "GET", path)).data;
      for (const key of ["cancelReason", "phoneNumber", "comment", "statusChangedBy", "statusChangedAt"]) {
        assert.equal(doc[key], undefined);
      }
      const initialValues = transformDocument(schema, parts)(doc);
      return (orderStatus) => {
        const { data } = handleInvisibleAttributes({ ...initialValues, orderStatus }, {
          schema, components: parts, initialValues,
        });
        return clerk("PUT", path, orderPatch(initialValues, data, doc));
      };
    };
    const first = await load();
    assert.equal((await first(CONFIRMED)).status, 200);
    const fresh = await load();
    assert.equal((await first(SHIPPED)).status, 409);
    assert.equal((await fresh(SHIPPED)).status, 200);
    assert.equal((await request(manager, "GET", path)).data.orderStatus, SHIPPED);
    const events = await app.strapi.db.query("api::order-event.order-event").findMany({
      where: { orderDocumentId: documentId }, orderBy: { revision: "asc" },
    });
    assert.deepEqual(events.map((event) => event.orderStatus), documentId === old.documentId ? [] : [PROCESSING, CONFIRMED, SHIPPED]);
    assert.ok((await app.f.stock(product)).every((n) => n === 8));
  }
  const detail = await app.post("query", {
    kind: "detail", ref: saved.ref, sessionDigest: attempt.guest,
  }, await app.makeToken(SCOPES));
  assert.equal(detail.status, 200);
  assert.equal(detail.body.money.totalKop, 10000);
  assert.deepEqual(detail.body.timeline.map(({ status }) => status), [PROCESSING, CONFIRMED, SHIPPED]);
});
