import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { SKIP_REASON } from "./support/strapi.mjs";
import { CUSTOMER, customerApp, digest } from "./support/customer.mjs";

let app;
before(async () => { app = await customerApp("customer_profile"); });
after(async () => app?.stop());

const stored = async (sessionDigest) => {
  const { resolveCustomer } = await import("../src/customer-account/sessions.js");
  const { customerId } = await resolveCustomer(app.strapi, sessionDigest);
  return app.strapi.db.query(CUSTOMER).findOne({ where: { customerId } });
};
const delivery = {
  deliveryType: "courier", settlementRef: "settlement-1", deliveryCityRef: "city-1", cityLabel: "Київ",
  street: "Хрещатик", house: "1",
};

test("a new profile is empty and belongs to the session", async () => {
  const { customer, request } = app;
  const { read, sessionDigest } = await customer("empty@example.test");
  assert.deepEqual((await read()).profile, {
    email: "empty@example.test", name: null, lastName: null, phoneE164: null, defaultDelivery: null,
    avatarVersion: null, profileRevision: 0, benefit: null,
  });
  const { status, cache } = await request("profile/read", {}, { sessionDigest });
  assert.deepEqual([status, cache], [200, "private, no-store"]);
  for (const context of [{}, { sessionDigest: digest() }]) {
    const response = await request("profile/read", {}, context);
    assert.deepEqual([response.status, response.body], [401, { error: "SIGNED_OUT" }]);
  }
});

test("stale profile edits keep the first change", async () => {
  const { act, read } = await app.customer("stale@example.test");
  const first = { name: "Олена" };
  const saved = (await act("profile/update", { expectedRevision: 0, patch: first })).body?.profile;
  const second = await act("profile/update", { expectedRevision: 0, patch: { name: "Ірина" } });
  assert.equal(second.status, 409);
  assert.deepEqual(second.body, { error: "STALE_PROFILE" });
  assert.equal(saved.name, first.name);
  assert.deepEqual((await read()).profile, saved);
  assert.equal(saved.profileRevision, 1);
});

test("of two simultaneous edits only one is saved", { skip: SKIP_REASON }, async () => {
  const { act, read } = await app.customer("parallel@example.test");
  const names = ["Перша", "Друга", "Третя"];
  const results = await Promise.all(names.map((name) => act("profile/update", { expectedRevision: 0, patch: { name } })));
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409, 409]);
  const { profile } = await read();
  assert.equal(profile.name, results.find(({ status }) => status === 200).body.profile.name);
  assert.equal(profile.profileRevision, 1);
});

test("a patch changes only its own fields and may clear them", async () => {
  const { act, sessionDigest } = await app.customer("patch@example.test");
  let revision = 0;
  const update = async (patch) => {
    const { status, body } = await act("profile/update", { expectedRevision: revision, patch });
    assert.equal(status, 200, JSON.stringify(body));
    revision = body.profile.profileRevision;
    return body.profile;
  };
  const full = await update({
    name: "  Анна   Марія ", lastName: "О’Ніл", phone: "067 123-45-67",
    defaultDelivery: { ...delivery, warehouseRef: "branch-1" },
  });
  assert.deepEqual([full.name, full.lastName, full.phoneE164], ["Анна Марія", "О’Ніл", "+380671234567"]);
  assert.deepEqual(full.defaultDelivery, delivery);
  assert.deepEqual(await update({ lastName: " " }), { ...full, lastName: null, profileRevision: 2 });
  const empty = await update({ name: null, phone: "", defaultDelivery: null });
  assert.deepEqual([empty.name, empty.phoneE164, empty.defaultDelivery], [null, null, null]);
  assert.equal((await stored(sessionDigest)).profileRevision, 3);
});

test("only a different number moves the phone revision, also when it is changed back", async () => {
  const { act, sessionDigest } = await app.customer("numbers@example.test");
  const revisions = [];
  for (const [expectedRevision, phone] of ["0671234567", "+380 67 123 45 67", "0501234567", "0671234567", null].entries()) {
    assert.equal((await act("profile/update", { expectedRevision, patch: { phone } })).status, 200);
    revisions.push((await stored(sessionDigest)).phoneRevision);
  }
  await act("profile/update", { expectedRevision: 5, patch: { name: "Ірина" } });
  revisions.push((await stored(sessionDigest)).phoneRevision);
  assert.deepEqual(revisions, [1, 1, 2, 3, 4, 4]);
});

test("foreign fields and malformed values never reach the profile", async () => {
  const { act, read } = await app.customer("fields@example.test");
  const { profile } = await read();
  for (const [patch, error] of [
    [{ email: "other@example.test" }, "INVALID_INPUT"], [{ customerId: "other" }, "INVALID_INPUT"],
    [{ benefit: { percent: 50 } }, "INVALID_INPUT"], [{ profileRevision: 7 }, "INVALID_INPUT"],
    [{ name: "Ірина", phoneRevision: 7 }, "INVALID_INPUT"], [{}, "INVALID_INPUT"], [null, "INVALID_INPUT"],
    [[], "INVALID_INPUT"], [{ name: 7 }, "INVALID_NAME"], [{ name: "a".repeat(101) }, "INVALID_NAME"],
    [{ name: "a\u0000b" }, "INVALID_NAME"], [{ lastName: { $ne: null } }, "INVALID_LAST_NAME"],
    [{ phone: "3800671234567" }, "INVALID_PHONE"], [{ phone: 380671234567 }, "INVALID_PHONE"],
    [{ defaultDelivery: { ...delivery, house: "" } }, "INVALID_DELIVERY"], [{ defaultDelivery: "" }, "INVALID_DELIVERY"],
  ]) {
    const { status, body } = await act("profile/update", { expectedRevision: 0, patch });
    assert.deepEqual([status, body], [400, { error }], JSON.stringify(patch));
  }
  for (const expectedRevision of [undefined, null, "0", -1, 0.5]) {
    const { status } = await act("profile/update", { expectedRevision, patch: { name: "Ірина" } });
    assert.equal(status, 400);
  }
  assert.equal((await act("profile/update", { expectedRevision: 0, patch: { name: "Ірина" }, customerId: "x" })).status, 400);
  assert.deepEqual((await read()).profile, profile);
});

test("a draft from an earlier session cannot be written to the account that replaced it", async () => {
  const { customer, request } = app;
  const first = await customer("first-owner@example.test");
  const second = await customer("second-owner@example.test");
  const input = { sessionVersion: first.sessionVersion, expectedRevision: 0, patch: { name: "Чужа" } };
  const { status, body } = await request("profile/update", input, { sessionDigest: second.sessionDigest });
  assert.deepEqual([status, body], [409, { error: "SESSION_CHANGED" }]);
  assert.equal((await second.read()).profile.name, null);
  await app.ok("logout", {}, { sessionDigest: first.sessionDigest });
  assert.equal((await first.act("profile/update", { expectedRevision: 0, patch: { name: "Пізня" } })).status, 401);
});

test("each profile operation needs its own token permission and the enabled account", async () => {
  const { request, customer, makeToken, strapi } = app;
  const { sessionDigest, sessionVersion } = await customer("scopes@example.test");
  const readOnly = await makeToken(["api::customer.customer.readProfile"]);
  const context = { sessionDigest };
  const change = { sessionVersion, expectedRevision: 0, patch: { name: "Ірина" } };
  assert.equal((await request("profile/read", {}, context, readOnly)).status, 200);
  assert.equal((await request("profile/update", change, context, readOnly)).status, 403);
  assert.equal((await request("profile/read", {}, context, null)).status, 401);
  strapi.config.set("customer-account.enabled", false);
  try {
    assert.equal((await request("profile/read", {}, context)).status, 404);
    assert.equal((await request("profile/update", change, context)).status, 404);
  } finally {
    strapi.config.set("customer-account.enabled", true);
  }
});
