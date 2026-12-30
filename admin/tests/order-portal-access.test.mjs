import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { SCOPES, portalApp } from "./support/portal.mjs";
import { digest } from "./support/customer.mjs";

let app;
before(async () => { app = await portalApp("portal_access"); });
after(() => app?.stop());

test("customer and guest reads share an IP but have separate bounded session quotas", async (t) => {
  const token = await app.makeToken(SCOPES);
  const customer = await app.account();
  const guest = digest();
  const ip = "192.0.2.61";
  const buyers = [];
  for (const account of [customer, undefined]) {
    const identity = account
      ? { customerSessionDigest: account.sessionDigest, sessionVersion: account.sessionVersion }
      : { sessionDigest: guest };
    const refs = [];
    for (let i = 0; i < 2; i++) {
      const attempt = await app.prepare({}, account ? undefined : guest, account);
      refs.push((await attempt.submit()).ref);
    }
    const read = (body) => app.post("query", { ip, ...identity, ...body }, token);
    buyers.push({ read, refs });
  }
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  for (const { read, refs } of buyers) {
    const first = await read({ kind: "list", limit: 1 });
    assert.equal(first.status, 200);
    const second = await read({ kind: "list", limit: 1, cursor: first.body.nextCursor });
    assert.deepEqual([...first.body.items, ...second.body.items].map((row) => row.ref).sort(), refs.sort());
    assert.equal((await read({ kind: "overview" })).body.activeCount, 2);
  }
  for (let i = 3; i < 120; i++) {
    for (const { read, refs } of buyers) {
      const reply = await read({ kind: "detail", ref: refs[i % 2] });
      assert.equal(reply.status, 200, "refresh " + i);
      assert.equal(reply.body.ref, refs[i % 2]);
    }
  }
  for (const [index, { read, refs }] of buyers.entries()) {
    const extra = index ? { customerSessionDigest: digest() } : { sessionDigest: digest() };
    for (const query of [{ kind: "list" }, { kind: "overview" }, { ref: refs[0] }, { kind: "detail", ref: refs[1] },
      { kind: "delivery", ref: refs[0] }]) {
      const reply = await read({ ...query, ...extra, ip: "192.0.2.62" });
      assert.equal(reply.status, 429);
      assert.deepEqual(reply.body, { error: "RATE_LIMITED" });
    }
  }
  const other = await app.prepare();
  assert.equal((await app.post("query", { ip, kind: "list", sessionDigest: other.guest }, token)).status, 200);
});

test("invalid sessions and access failures keep the original IP quota separately from valid reads", async (t) => {
  const token = await app.makeToken(SCOPES);
  const active = await app.prepare();
  const { ref } = await active.submit();
  const other = await app.prepare();
  const expired = await app.prepare();
  await app.f.db("order_sessions").where({ session_digest: expired.guest }).update({ expires_at: Date.now() - 1000 });
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const ip = "192.0.2.63";
  const post = (payload) => app.post("query", { ip, ...payload }, token);
  for (let i = 0; i < 15; i++) {
    for (const credentials of [
      { sessionDigest: digest() }, { customerSessionDigest: digest() },
      { sessionDigest: expired.guest }, { sessionDigest: other.guest },
    ]) {
      assert.equal((await post({ ...credentials, ref })).status, 403);
    }
  }
  for (const credentials of [
    {}, { sessionDigest: "invalid" }, { sessionDigest: digest() }, { customerSessionDigest: digest() },
    { sessionDigest: expired.guest },
  ]) {
    const reply = await post({ kind: "list", ...credentials });
    assert.equal(reply.status, 429);
  }
  assert.equal((await post({ kind: "detail", sessionDigest: other.guest, ref })).status, 403);
  assert.equal((await post({ sessionDigest: active.guest, ref })).status, 200);
});

test("revoked access remains a denial under an exhausted IP denial quota for customers and guests", async (t) => {
  const { limitIp } = await import("../src/customer-account/limits.js");
  const { issueTransferCode, restore } = await import("../src/order-portal/access.js");
  const buyer = await app.account();
  const token = await app.makeToken(SCOPES);
  const ip = "192.0.2.66";
  const account = { customerSessionDigest: buyer.sessionDigest, sessionVersion: buyer.sessionVersion };
  const signed = await (await app.prepare({}, undefined, buyer)).submit();
  const guest = await app.prepare();
  const local = await guest.submit();
  const other = await app.prepare();
  const query = (actor, body) => app.post("query", { ip, ...actor, ...body }, token);
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  for (let i = 0; i < 60; i++) await limitIp(app.strapi, "portalQuery", ip);
  const browser = { sessionDigest: guest.guest };
  const own = { kind: "detail", ref: signed.ref };
  const independent = { kind: "detail", ref: local.ref };
  assert.equal((await query(account, own)).body.ref, signed.ref);
  assert.equal((await query(browser, independent)).body.ref, local.ref);
  assert.deepEqual(await query({ ...account, sessionVersion: "stale" }, { kind: "overview" }), {
    status: 409, body: { error: "SESSION_CHANGED" }, cache: "private, no-store",
  });
  await app.f.db("customer_orders").where({ ref: signed.ref }).update({ access: "revoked", customer_id: null });
  for (const body of [own, { ...own, ref: "a".repeat(43) }, { ...own, kind: "delivery" }, { kind: "list", cursor: signed.ref }]) {
    assert.deepEqual(await query(account, body), { status: 403, body: { error: "ORDER_ACCESS" }, cache: "private, no-store" });
  }
  assert.deepEqual((await query(account, { kind: "overview" })).body.items, []);
  assert.deepEqual((await query(account, { kind: "list" })).body.items, []);
  assert.equal((await query({ ...account, ...browser }, independent)).body.ref, local.ref);
  const { code } = await issueTransferCode(app.strapi, local.ref, guest.guest);
  await restore(app.strapi, code, other.guest);
  assert.equal((await query(browser, independent)).status, 403);
  assert.equal((await query({ sessionDigest: other.guest }, independent)).body.ref, local.ref);
  await assert.rejects(limitIp(app.strapi, "portalQuery", ip), /RATE_LIMITED/);
});

test("a second device ending the session during a detail read hides the result and preserves separate guest access", async () => {
  const token = await app.makeToken(SCOPES);
  const account = await app.account();
  const device = await app.login(account.email);
  const draft = await app.prepare({}, undefined, account);
  const { ref } = await draft.submit();
  const guest = await (await app.prepare({}, draft.guest)).submit();
  const customer = { customerSessionDigest: account.sessionDigest, sessionVersion: account.sessionVersion };
  const detail = { kind: "detail", ref };
  const query = (body) => app.post("query", body, token);
  assert.equal((await query({ ...customer, ...detail })).body.ref, ref);
  let ended = false;
  const stop = app.strapi.db.lifecycles.subscribe({
    models: ["api::order-event.order-event"],
    async afterFindMany() {
      if (ended) return;
      ended = true;
      await app.ok("logoutAll", {}, { sessionDigest: device });
    },
  });
  try {
    const result = await query({ ...customer, ...detail });
    assert.ok(ended);
    assert.equal(result.status, 403);
    assert.deepEqual(result.body, { error: "ORDER_ACCESS" });
  } finally {
    stop();
  }
  const browser = { sessionDigest: draft.guest, customerSessionDigest: account.sessionDigest };
  for (const kind of ["list", "overview"]) {
    assert.equal((await query({ ...browser, ...customer, kind })).status, 409);
  }
  assert.deepEqual((await query({ ...browser, kind: "list" })).body.items.map((row) => row.ref), [guest.ref]);
  assert.equal((await query({ ...browser, ...detail })).status, 403);
  const fresh = await app.login(account.email);
  assert.equal((await query({ customerSessionDigest: fresh, ...detail })).body.ref, ref);
});

test("an expired guest or delivery session cannot finish a slow private read", async () => {
  const token = await app.makeToken(SCOPES);
  const account = await app.account();
  const customer = { customerSessionDigest: account.sessionDigest, sessionVersion: account.sessionVersion };
  const signed = await (await app.prepare({}, undefined, account)).submit();
  const draft = await app.prepare();
  const { ref } = await draft.submit();
  for (const [body, model, event, expire] of [
    [{ kind: "detail", ref, sessionDigest: draft.guest }, "api::order-event.order-event", "afterFindMany",
      () => app.post("session", { sessionDigest: draft.guest, logout: true }, token)],
    [{ kind: "delivery", ref: signed.ref, ...customer }, "api::customer.customer", "afterFindOne",
      () => app.ok("logout", {}, { sessionDigest: account.sessionDigest })],
  ]) {
    const read = () => app.post("query", body, token);
    assert.equal((await read()).status, 200);
    let expired = false;
    const stop = app.strapi.db.lifecycles.subscribe({
      models: [model],
      async [event]() {
        if (expired) return;
        expired = true;
        await expire();
      },
    });
    try {
      const result = await read();
      assert.ok(expired);
      assert.equal(result.status, 403);
      assert.deepEqual(result.body, { error: "ORDER_ACCESS" });
    } finally {
      stop();
    }
  }
});

test("order queries retain an aggregate IP limit even across distinct valid sessions", async (t) => {
  const token = await app.makeToken(SCOPES);
  const attempt = await app.prepare();
  const other = await app.prepare();
  const { ref } = await attempt.submit();
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const ip = "192.0.2.64";
  const read = (ip) => app.post("query", { ip, kind: "list", sessionDigest: other.guest }, token);
  const { fingerprint } = await import("../src/customer-account/email.js");
  const bucket = fingerprint(app.strapi, "limit", "portalQuery:aggregate", ip, Math.floor(now / 900000));
  await app.f.db("customer_auth_limits").insert({ bucket, hits: 1199, expires_at: now + 900000 });
  assert.equal((await app.post("query", { ip, ref, sessionDigest: attempt.guest }, token)).status, 200);
  assert.equal((await read(ip)).status, 429);
  assert.equal((await read("192.0.2.65")).status, 200);
});

test("foreign session cannot use an attempt, reference, phone or customer token to read orders", async () => {
  const token = await app.makeToken(SCOPES);
  const body = { create: true, sessionDigest: digest(), checkout: await app.form() };
  for (const bearer of [null, app.token]) {
    const denied = await app.post("session", body, bearer);
    assert.ok([401, 403].includes(denied.status));
  }
  const session = await app.post("session", body, token);
  assert.equal(session.status, 200, JSON.stringify(session.body));
  assert.equal(session.cache, "private, no-store");
  body.checkout.idempotencyKey = session.body.idempotencyKey;
  const saved = await app.post("submit", body, token);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const denied = await app.post("submit", { ...body, sessionDigest: digest() }, token);
  assert.deepEqual(denied.body, { error: "ORDER_ACCESS" });
  const { ref } = saved.body;
  const unknown = await app.post("query", { sessionDigest: digest(), ref: digest() }, token);
  const foreign = await app.post("query", { sessionDigest: digest(), ref }, token);
  assert.equal(foreign.status, 403);
  assert.deepEqual(foreign.body, unknown.body);
  const own = await app.post("query", { sessionDigest: body.sessionDigest, ref }, token);
  assert.equal(own.body.ref, ref);
  assert.equal(own.body.idempotencyKey, undefined);
  assert.equal(own.body.customerId, undefined);
});

test("a guest transfer version survives order edits and changes on same-millisecond reissue", async (t) => {
  const token = await app.makeToken(SCOPES);
  const { guest, submit } = await app.prepare();
  const { ref, receipt } = await submit();
  const post = (operation, body) => app.post(operation, { sessionDigest: guest, ...body }, token);
  const issue = async () => {
    const reply = await post("action", { command: { kind: "issueTransferCode", ref } });
    assert.equal(reply.status, 200);
    return reply.body;
  };
  const read = async () => {
    const reply = await post("query", { kind: "detail", ref });
    assert.equal(reply.status, 200);
    assert.equal(reply.cache, "private, no-store");
    return reply.body;
  };
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const first = await issue();
  assert.match(first.transferVersion, /^[0-9a-f-]{36}$/);
  const initial = await read();
  assert.equal(initial.transferVersion, first.transferVersion);
  await app.f.orders().where({ id: Number(receipt.transaction_id) }).increment("revision");
  const edited = await read();
  assert.equal(edited.revision, initial.revision + 1);
  assert.equal(edited.transferVersion, first.transferVersion);
  const next = await issue();
  assert.equal(next.expiresAt, first.expiresAt);
  assert.notEqual(next.transferVersion, first.transferVersion);
  const current = await read();
  assert.equal(current.transferVersion, next.transferVersion);
  const row = await app.f.db("order_accesses").where({ session_digest: guest }).first();
  for (const value of [next.code, row.transfer_digest, guest, row.order_document_id]) {
    assert.ok(!JSON.stringify(current).includes(value));
  }
  assert.equal((await post("query", { ref })).body.transferVersion, undefined);
  assert.equal((await post("query", { kind: "list" })).body.items[0].transferVersion, undefined);
  await app.f.db("order_accesses").where({ session_digest: guest }).update({ transfer_version: null });
  const legacy = await read();
  assert.equal(legacy.transferActive, true);
  assert.equal(legacy.transferVersion, undefined);
});

test("restore once transfers only one guest order, supersedes earlier codes and respects logout", async () => {
  const { strapi } = app;
  const { issueTransferCode, restore, revokeGuest, readOrder } = await import("../src/order-portal/access.js");
  const guest = digest();
  const first = await (await app.prepare({}, guest)).submit();
  const second = await (await app.prepare({}, guest)).submit();
  const next = digest();
  const other = digest();
  await app.prepare({}, next);
  await app.prepare({}, other);
  const read = (sessionDigest) => readOrder(strapi, { sessionDigest }, first.ref);
  assert.ok(!(await read(guest)).transferActive);
  const prior = await issueTransferCode(strapi, first.ref, guest);
  const current = await issueTransferCode(strapi, first.ref, guest);
  const issued = await read(guest);
  assert.equal(issued.transferActive, true);
  assert.ok(!JSON.stringify(issued).includes(current.code));
  assert.match(current.code, /^[a-zA-Z0-9_-]{43}$/);
  await assert.rejects(restore(strapi, prior.code, next), /ORDER_ACCESS/);
  const responses = await Promise.allSettled([restore(strapi, current.code, next), restore(strapi, current.code, other)]);
  assert.equal(responses.filter((r) => r.status === "fulfilled").length, 1);
  const winner = responses[0].status === "fulfilled" ? next : other;
  assert.ok(!(await read(winner)).transferActive);
  assert.equal((await read(winner)).transferVersion, undefined);
  await assert.rejects(readOrder(strapi, { sessionDigest: guest }, first.ref), /ORDER_ACCESS/);
  assert.equal((await readOrder(strapi, { sessionDigest: winner }, first.ref)).ref, first.ref);
  assert.equal((await readOrder(strapi, { sessionDigest: guest }, second.ref)).ref, second.ref);
  await assert.rejects(readOrder(strapi, { sessionDigest: winner }, second.ref), /ORDER_ACCESS/);
  await revokeGuest(strapi, guest);
  await assert.rejects(readOrder(strapi, { sessionDigest: guest }, second.ref), /ORDER_ACCESS/);
  const owner = await app.account();
  const own = await (await app.prepare({}, next, owner)).submit();
  await assert.rejects(issueTransferCode(strapi, own.ref, next), /ORDER_ACCESS/);
});

test("expired transfer no longer offers cancellation when reopening a guest order", async () => {
  const { issueTransferCode, readOrder } = await import("../src/order-portal/access.js");
  const { submit, guest } = await app.prepare();
  const { ref } = await submit();
  const read = () => readOrder(app.strapi, { sessionDigest: guest }, ref);
  await issueTransferCode(app.strapi, ref, guest);
  assert.equal((await read()).transferActive, true);
  await app.f.db("order_accesses").where({ session_digest: guest }).update({ transfer_expires_at: Date.now() - 1 });
  assert.ok(!(await read()).transferActive);
  assert.equal((await read()).transferVersion, undefined);
  assert.ok((await read()).allowedActions.includes("issueTransferCode"));
});

test("a scoped portal cannot be replaced with order.find or a generic mutation", async () => {
  const { f, makeToken, url } = app;
  const { checkout, submit } = await app.prepare();
  const saved = await submit();
  const id = Number(saved.receipt.transaction_id);
  const order = await f.orderRow({ id });
  const token = await makeToken(["find", "findOne", "update", "delete"].map((x) => "api::order.order." + x));
  const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
  const path = url + "/api/orders/" + order.document_id;
  const read = await fetch(path, { headers });
  assert.ok([403, 404].includes(read.status));
  const body = JSON.stringify({ query: "query($key: String!) { orders_connection(filters:{idempotencyKey:{eq:$key}}) { data { id attributes { name phoneNumber } } } }",
    variables: { key: checkout.idempotencyKey } });
  const graph = await (await fetch(url + "/graphql", { method: "POST", headers, body })).json();
  assert.deepEqual(graph.data?.orders_connection?.data, []);
  const update = await fetch(path, { method: "PUT", headers, body: JSON.stringify({ data: { name: "Other" } }) });
  assert.ok([403, 404].includes(update.status));
  assert.equal((await f.orderRow({ id })).name, "Buyer");
  const remove = await fetch(path, { method: "DELETE", headers });
  assert.ok([403, 404].includes(remove.status));
  assert.equal((await f.orderRow({ id })).name, "Buyer");
});

test("versioned commands check rights and stale revisions, and replay only the same action", async () => {
  const { executeOrderAction } = await import("../src/order-portal/commands.js");
  const { issueTransferCode } = await import("../src/order-portal/access.js");
  const { guest, submit } = await app.prepare();
  const { ref, revision } = await submit();
  await issueTransferCode(app.strapi, ref, guest);
  const payload = { ref, actionId: digest(), kind: "cancelTransfer", expectedRevision: revision, payload: {} };
  const run = (sessionDigest, patch) => executeOrderAction(app.strapi, { sessionDigest }, { ...payload, ...patch });
  await assert.rejects(run(digest()), /ORDER_ACCESS/);
  const accepted = await run(guest);
  assert.equal(accepted.view.revision, revision + 1);
  assert.ok(!accepted.view.transferActive);
  assert.equal(accepted.view.transferVersion, undefined);
  assert.deepEqual(await run(guest), accepted);
  await assert.rejects(run(guest, { payload: { ref } }), /ACTION_CONFLICT/);
  await assert.rejects(run(guest, { actionId: digest() }), /STALE_ORDER/);
});

test("a staff sender can sweep a new order but cannot read it via the legacy key or generic REST", async () => {
  const { load, SRC } = await import("./support/storefront-modules.mjs");
  const { join } = await import("node:path");
  const { createRequire } = await import("node:module");
  const { print } = createRequire(import.meta.url)("graphql");
  const queries = load(join(SRC, "query/order.ts"));
  const { checkout, submit } = await app.prepare();
  const saved = await submit();
  const order = await app.f.orderRow({ id: Number(saved.receipt.transaction_id) });
  const token = await app.makeToken(["find", "findOne", "claimNotification", "markNotified"].map((x) => "api::order.order." + x));
  const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
  const graph = async (query, variables) => {
    const response = await fetch(app.url + "/graphql", {
      method: "POST", headers, body: JSON.stringify({ query: print(query), variables }),
    });
    const { errors, data } = await response.json();
    assert.equal(errors, undefined);
    return data.orders.data;
  };
  const pending = await graph(queries.GET_UNNOTIFIED_ORDERS_QUERY, { limit: 30 });
  assert.ok(pending.some((item) => String(item.id) === String(order.id)));
  const byDocument = await graph(queries.GET_ORDER_BY_DOCUMENT_ID_QUERY, { documentId: order.document_id });
  assert.equal(byDocument.length, 1);
  const legacy = await graph(queries.GET_ORDER_BY_KEY_QUERY, { key: checkout.idempotencyKey });
  assert.equal(legacy.length, 0);
  const generic = await fetch(app.url + "/api/orders/" + order.document_id, { headers });
  assert.ok([403, 404].includes(generic.status));
  const rest = async (action, data = {}) => fetch(app.url + "/api/orders/" + order.id + "/" + action, {
    method: "POST", headers, body: JSON.stringify(data),
  });
  assert.equal((await rest("mark-notified", { posts: [] })).status, 400);
  assert.equal((await (await rest("claim-notification")).json()).data.claimed, true);
  assert.equal((await (await rest("claim-notification")).json()).data.claimed, false);
  assert.equal((await (await rest("mark-notified")).json()).data.marked, true);
  assert.equal((await (await rest("claim-notification")).json()).data.notified, true);
  assert.equal((await graph(queries.GET_UNNOTIFIED_ORDERS_QUERY, { limit: 30 })).some((item) => String(item.id) === String(order.id)), false);
  for (const relation of ["order-posts", "order-comments", "order-changes", "reviews"]) {
    const result = await fetch(app.url + "/api/" + relation + "?populate=order", { headers });
    assert.ok([403, 404].includes(result.status), relation);
  }
});

test("an archive reference stays private until an explicit view grant and stops working on revocation", async () => {
  const { CANCELLED } = await import("./order-fixtures.mjs");
  const { indexOrder } = await import("../src/customer-account/order-index.js");
  const { resolveCustomer } = await import("../src/customer-account/sessions.js");
  const buyer = await app.account();
  const { customerId } = await resolveCustomer(app.strapi, buyer.sessionDigest);
  const token = await app.makeToken(SCOPES);
  const order = await app.f.insertOrder({ status: CANCELLED, stock_reserved: false, phone_number: "+380 67 111 32 32" });
  const { orderDocumentId } = await indexOrder(order, app.strapi);
  const index = app.strapi.db.query("api::customer-order.customer-order");
  const where = { orderDocumentId };
  const { ref } = await index.findOne({ where });
  const query = () => app.post("query", { ref, sessionDigest: digest(), customerSessionDigest: buyer.sessionDigest }, token);
  assert.equal((await query()).status, 403);
  await index.update({ where, data: { customerId, source: "manager", access: "view", revision: 2 } });
  assert.deepEqual((await query()).body, { ref, status: CANCELLED, revision: null, contentRevision: null, allowedActions: [] });
  await index.update({ where, data: { access: "revoked", revision: 3 } });
  assert.equal((await query()).status, 403);
});

test("a lost acceptance response recovers one pending staff post through concurrent HTTP claims", async (t) => {
  const { load, SRC } = await import("./support/storefront-modules.mjs");
  const { join } = await import("node:path");
  const { createOrderNotifier } = load(join(SRC, "lib/orderNotifier.ts"));
  const { deliveryDeps } = load(join(SRC, "lib/orderDelivery.ts"));
  const token = await app.makeToken(SCOPES);
  const { guest, checkout } = await app.prepare();
  const post = (sessionDigest = guest, patch) =>
    app.post("submit", { sessionDigest, checkout: { ...checkout, ...patch } }, token);
  const before = await app.f.orderCount();
  const first = await post();
  assert.ok(first.body.notification);
  const denied = await post(digest());
  assert.deepEqual(denied.body, { error: "ORDER_ACCESS" });
  const changed = await post(guest, { city: "Other" });
  assert.deepEqual(changed.body, { error: "ATTEMPT_CHANGED" });
  const replays = await Promise.all([post(), post()]);
  for (const { body } of replays) {
    assert.equal(body.replayed, true);
    assert.deepEqual(body.receipt, first.body.receipt);
    assert.deepEqual(body.notification, first.body.notification);
  }
  const previous = { ...process.env };
  t.after(() => {
    for (const key of ["STRAPI_URL", "API_TOKEN"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  process.env.STRAPI_URL = app.url;
  process.env.API_TOKEN = await app.makeToken(["claimNotification", "markNotified"].map((x) => "api::order.order." + x));
  const sent = [];
  const delivery = {
    ...deliveryDeps(2000, Date.now() + 60000),
    sendPart: async (text) => { sent.push(text); return 86666; },
  };
  const id = first.body.receipt.transaction_id;
  await Promise.all(replays.map(({ body }) => createOrderNotifier({ delivery }).notifyOrder(body.notification, id)));
  assert.equal(sent.length, 1);
  assert.ok((await app.f.orderRow({ id })).notified_at);
  assert.equal((await post()).body.notification, undefined);
  assert.equal(await app.f.orderCount(), before + 1);
  assert.deepEqual(await app.f.stock(checkout.items[0].compositeId), [1, 1, 1, 1]);
});
