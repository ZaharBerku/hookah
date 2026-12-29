import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { CANCELLED, PROCESSING, createOrderFixtures } from "./order-fixtures.mjs";
import { adminClient, createTestImage, dialect, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const { LOCK_WAIT } = require("../src/api/order/utils/order-stock.js");
const {
  ERRORS,
  RETRYABLE,
  createStorefrontNotifier,
  deliverStorefront,
  refreshStorefront,
  stopStorefrontNotifier,
  storefrontNotifierIdle,
} = require("../src/storefront/refresh.js");
const { mergeChanges, readCatalogState } = require("../src/storefront/catalog-state.js");
const {
  TABLE: DELIVERY_TABLE,
  loadPending,
  publishForDelivery,
} = require("../src/storefront/delivery.js");
const { TOOL_NAME, registerStorefrontMcpTool } = require("../src/storefront/mcp-tool.js");

const SECRET = "test-revalidate-secret";
const PRODUCT_UID = "api::product.product";
const ORDER_UID = "api::order.order";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const startStub = async () => {
  const requests = [];
  let respond = (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, revalidatedAt: "2026-12-01T10:00:00.000Z" }));
  };
  let onRequest = () => {};
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const entry = {
      method: request.method,
      path: request.url,
      authorization: request.headers.authorization,
    };
    Object.defineProperty(entry, "body", { value: text ? JSON.parse(text) : undefined });
    requests.push(entry);
    try {
      await onRequest(entry);
    } finally {
      respond(request, response);
    }
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    url: `${base}/api/revalidate`,
    base,
    requests,
    respondWith(handler) {
      respond = handler;
    },
    onRequest(handler) {
      onRequest = handler;
    },
    status(code, body = {}) {
      respond = (_request, response) => {
        response.writeHead(code, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      };
    },
    reset() {
      requests.length = 0;
      onRequest = () => {};
      this.status(200, { ok: true, revalidatedAt: "2026-12-01T10:00:00.000Z" });
    },
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(done);
      }),
  };
};

const fakeStrapi = (config) => {
  const warnings = [];
  return {
    warnings,
    config: {
      get: (key, fallback) => (key.startsWith("storefront.") ? config[key.slice(11)] ?? fallback : fallback),
    },
    log: { warn: (message) => warnings.push(message) },
  };
};

describe("refreshStorefront", () => {
  let stub;

  before(async () => {
    stub = await startStub();
  });
  beforeEach(() => stub.reset());
  after(() => stub.close());

  const configured = (extra = {}) =>
    fakeStrapi({ revalidateUrl: stub.url, revalidateSecret: SECRET, revalidateTimeoutMs: 300, ...extra });

  test("posts the bearer secret and returns the storefront's revalidatedAt", async () => {
    const strapi = configured();
    const result = await refreshStorefront(strapi);
    assert.deepEqual(result, { ok: true, status: 200, revalidatedAt: "2026-12-01T10:00:00.000Z" });
    assert.deepEqual(stub.requests, [
      { method: "POST", path: "/api/revalidate", authorization: `Bearer ${SECRET}` },
    ]);
    assert.deepEqual(strapi.warnings, []);
  });

  test("a wrong secret is reported as UNAUTHORIZED without logging the secret", async () => {
    stub.status(401, { error: "Unauthorized" });
    const strapi = configured();
    const result = await refreshStorefront(strapi, { reason: "a test" });
    assert.deepEqual(result, { ok: false, status: 401, error: ERRORS.unauthorized });
    assert.equal(strapi.warnings.length, 1);
    assert.match(strapi.warnings[0], /after a test failed: UNAUTHORIZED \(HTTP 401\)/);
    assert.ok(!strapi.warnings[0].includes(SECRET));
  });

  test("only a 503 that names the missing secret is a storefront setting, other 503s are retried", async () => {
    stub.status(503, { error: "NOT_CONFIGURED" });
    const result = await refreshStorefront(configured());
    assert.deepEqual(result, { ok: false, status: 503, error: ERRORS.storefrontNotConfigured });
    assert.equal(RETRYABLE.has(result.error), false);

    const answers = [
      ["text/plain", "temporarily unavailable"],
      ["application/json", JSON.stringify({ error: { code: "DEPLOYMENT_PAUSED" } })],
      ["application/json", JSON.stringify({ error: "NOT_CONFIGURED", pad: "x".repeat(70_000) })],
      ["application/json", ""],
    ];
    for (const [type, text] of answers) {
      stub.respondWith((_request, response) => {
        response.writeHead(503, { "content-type": type });
        response.end(text);
      });
      const answer = await refreshStorefront(configured());
      assert.deepEqual(answer, { ok: false, status: 503, error: ERRORS.badStatus }, text.slice(0, 40));
      assert.equal(RETRYABLE.has(answer.error), true);
    }
  });

  test("other statuses and redirects are not followed", async () => {
    stub.respondWith((_request, response) => {
      response.writeHead(308, { location: `${stub.base}/elsewhere` });
      response.end();
    });
    const result = await refreshStorefront(configured());
    assert.deepEqual(result, { ok: false, status: 308, error: ERRORS.badStatus });
    assert.equal(stub.requests.length, 1);

    stub.status(500);
    assert.deepEqual(await refreshStorefront(configured()), {
      ok: false,
      status: 500,
      error: ERRORS.badStatus,
    });
  });

  test("a slow storefront times out", async () => {
    stub.onRequest(() => sleep(1000));
    const startedAt = Date.now();
    const result = await refreshStorefront(configured());
    assert.deepEqual(result, { ok: false, status: null, error: ERRORS.timeout });
    assert.ok(Date.now() - startedAt < 900);
  });

  test("an unreachable storefront is reported, not thrown", async () => {
    const closed = await startStub();
    const url = closed.url;
    await closed.close();
    const result = await refreshStorefront(configured({ revalidateUrl: url }));
    assert.deepEqual(result, { ok: false, status: null, error: ERRORS.unreachable });
  });

  test("without a URL or secret nothing is sent", async () => {
    for (const config of [
      {},
      { revalidateUrl: stub.url },
      { revalidateSecret: SECRET },
      { revalidateUrl: "not a url", revalidateSecret: SECRET },
      { revalidateUrl: "ftp://example.test/revalidate", revalidateSecret: SECRET },
    ]) {
      const strapi = fakeStrapi(config);
      assert.deepEqual(await refreshStorefront(strapi), {
        ok: false,
        status: null,
        error: ERRORS.notConfigured,
      });
    }
    assert.equal(stub.requests.length, 0);
  });

  test("never rejects, even when the config or logger throws", async () => {
    const broken = {
      config: {
        get: () => {
          throw new Error("boom");
        },
      },
      log: {
        warn: () => {
          throw new Error("boom");
        },
      },
    };
    assert.deepEqual(await refreshStorefront(broken), {
      ok: false,
      status: null,
      error: ERRORS.unreachable,
    });
  });

  test("a change list travels as a JSON body", async () => {
    const result = await refreshStorefront(configured(), {
      body: { revision: 7, products: [{ odId: 12, compositeId: "12-coal" }] },
    });
    assert.equal(result.ok, true);
    assert.deepEqual(stub.requests[0].body, {
      revision: 7,
      products: [{ odId: 12, compositeId: "12-coal" }],
    });
    await refreshStorefront(configured());
    assert.equal(stub.requests[1].body, undefined);
  });
});

describe("createStorefrontNotifier", () => {
  const OK = { ok: true, status: 200, revalidatedAt: "2026-12-06T10:00:00.000Z" };

  // Pending publications live in memory here: one row per publication, acknowledged by id.
  const createStore = () => {
    const store = { revision: 0, rows: [], nextId: 1 };
    store.record = (change) => {
      store.revision += 1;
      store.rows.push({ id: store.nextId++, revision: store.revision, epoch: "e", scope: change });
      return { scope: change, state: { revision: store.revision, epoch: "e" } };
    };
    store.load = () =>
      store.rows.length === 0
        ? null
        : {
            ids: store.rows.map(({ id }) => id),
            revision: store.rows.at(-1).revision,
            epoch: "e",
            scope: store.rows.map(({ scope }) => scope).reduce(mergeChanges),
          };
    store.acknowledge = ({ ids }) => {
      store.rows = store.rows.filter(({ id }) => !ids.includes(id));
    };
    return store;
  };

  const POLL = 1000;

  const harness = ({
    deliverWith = () => OK,
    publishWith,
    publishRecorded,
    acknowledgeWith,
    store = createStore(),
  } = {}) => {
    const published = [];
    const delivered = [];
    const timers = [];
    const logs = [];
    const rebuilt = [];
    const rebuildOptions = [];
    let gate = null;
    let onDeliver = () => {};
    const notifier = createStorefrontNotifier({
      rebuild: (scope, options) => {
        rebuilt.push(scope);
        rebuildOptions.push(options);
      },
      publish: async (change) => {
        if (publishWith) await publishWith(change);
        const result = store.record(change);
        published.push({ revision: result.state.revision, change });
        return result;
      },
      ...(publishRecorded && { publishRecorded: () => publishRecorded(store) }),
      load: async () => store.load(),
      acknowledge: async (pending) => {
        if (acknowledgeWith) await acknowledgeWith(pending);
        store.acknowledge(pending);
      },
      deliver: async (body) => {
        delivered.push(body);
        onDeliver(body);
        if (gate) await gate.promise;
        return deliverWith(body);
      },
      log: (message) => logs.push(message),
      retryDelaysMs: [10, 20],
      settleDelayMs: 50,
      pollMs: POLL,
      setTimer: (callback, delay) => {
        const timer = { callback, delay, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimer: (timer) => {
        timer.cleared = true;
      },
    });
    return {
      notifier,
      store,
      published,
      delivered,
      logs,
      rebuilt,
      rebuildOptions,
      timers,
      duringDelivery(callback) {
        onDeliver = callback;
      },
      hold() {
        gate = Promise.withResolvers();
      },
      release() {
        gate?.resolve();
        gate = null;
      },
      async fire(delay) {
        const timer = timers.find((item) => item.delay === delay && !item.cleared && !item.fired);
        assert.ok(timer, `no pending ${delay} ms timer`);
        timer.fired = true;
        timer.callback();
        await sleep(5);
      },
      pending: () => timers.filter((item) => !item.cleared && !item.fired).map((item) => item.delay),
    };
  };

  const product = (odId) => ({ odId, compositeId: `${odId}-item` });

  test("sequential changes each publish and reach the storefront", async () => {
    const h = harness();
    assert.deepEqual(await h.notifier.notify({ products: [product(1)] }), OK);
    assert.deepEqual(await h.notifier.notify({ all: true }), OK);
    assert.deepEqual(h.delivered, [
      { revision: 1, epoch: "e", products: [product(1)] },
      { revision: 2, epoch: "e", all: true },
    ]);
  });

  test("changes during a delivery merge into one follow-up that covers every caller", async () => {
    const h = harness();
    h.hold();
    const first = h.notifier.notify({ products: [product(1)] });
    await sleep(5);
    const burst = [
      h.notifier.notify({ products: [product(2), product(3)] }),
      h.notifier.notify({ products: [product(3), product(4)] }),
      h.notifier.notify({ products: [product(2)] }),
    ];
    assert.equal(h.delivered.length, 1);
    h.release();
    const results = await Promise.all([first, ...burst]);
    assert.ok(results.every((result) => result.ok));
    assert.deepEqual(h.delivered, [
      { revision: 1, epoch: "e", products: [product(1)] },
      { revision: 2, epoch: "e", products: [product(2), product(3), product(4)] },
    ]);
    assert.equal(h.published.length, 2);
  });

  test("a full refresh absorbs targeted changes and a later targeted change stays targeted", async () => {
    const h = harness();
    h.hold();
    const first = h.notifier.notify({ products: [product(1)] });
    await sleep(5);
    const merged = [h.notifier.notify({ products: [product(2)] }), h.notifier.notify({ all: true })];
    h.release();
    await Promise.all([first, ...merged]);
    await h.notifier.notify({ products: [product(5)] });
    assert.deepEqual(h.delivered, [
      { revision: 1, epoch: "e", products: [product(1)] },
      { revision: 2, epoch: "e", all: true },
      { revision: 3, epoch: "e", products: [product(5)] },
    ]);
  });

  test("a change made during the follow-up gets another delivery after it", async () => {
    const h = harness();
    h.hold();
    const first = h.notifier.notify({ products: [product(1)] });
    await sleep(5);
    const second = h.notifier.notify({ products: [product(2)] });
    h.release();
    await first;
    h.hold();
    await sleep(5);
    const third = h.notifier.notify({ products: [product(3)] });
    h.release();
    await Promise.all([second, third]);
    assert.deepEqual(
      h.delivered.map(({ revision }) => revision),
      [1, 2, 3]
    );
  });

  test("a failed delivery is sent again with the same revision, backing off to the longest delay", async () => {
    let failures = 4;
    const h = harness({
      deliverWith: () => (failures-- > 0 ? { ok: false, status: 502, error: ERRORS.badStatus } : OK),
    });
    const result = await h.notifier.notify({ products: [product(1)] });
    assert.deepEqual(result, { ok: false, status: 502, error: ERRORS.badStatus });
    assert.deepEqual(h.pending(), [10]);
    await h.fire(10);
    assert.deepEqual(h.pending(), [20]);
    await h.fire(20);
    assert.deepEqual(h.pending(), [20]);
    await h.fire(20);
    assert.deepEqual(h.pending(), [20]);
    assert.equal(h.store.rows.length, 1, "the refresh stays pending until it is acknowledged");
    await h.fire(20);
    assert.deepEqual(h.pending(), [50, POLL]);
    assert.deepEqual(h.store.rows, []);
    assert.deepEqual(
      h.delivered.map(({ revision }) => revision),
      [1, 1, 1, 1, 1]
    );
    assert.equal(h.published.length, 1);

    failures = 1;
    await h.notifier.notify({ products: [product(2)] });
    assert.deepEqual(h.pending(), [50, 10], "a later failure starts the backoff again");
  });

  test("a pending refresh absorbs the next change and goes out once with the latest revision", async () => {
    let failing = true;
    const h = harness({
      deliverWith: () => (failing ? { ok: false, status: 503, error: ERRORS.badStatus } : OK),
    });
    await h.notifier.notify({ products: [product(1)] });
    failing = false;
    const next = await h.notifier.notify({ products: [product(2)] });
    assert.deepEqual(next, OK);
    assert.deepEqual(h.delivered.at(-1), { revision: 2, epoch: "e", products: [product(1), product(2)] });
    assert.deepEqual(h.store.rows, []);
  });

  test("a failed publication keeps the change for the next attempt", async () => {
    let fail = true;
    const h = harness({
      publishWith: async () => {
        if (fail) throw new Error("database is down");
      },
    });
    const result = await h.notifier.notify({ products: [product(1)] });
    assert.deepEqual(result, { ok: false, status: null, error: ERRORS.publishFailed });
    assert.match(h.logs[0], /publication failed: database is down/);
    assert.equal(h.delivered.length, 0);
    fail = false;
    await h.fire(10);
    assert.deepEqual(h.delivered, [{ revision: 1, epoch: "e", products: [product(1)] }]);
  });

  test("settings errors on either side are tried again only after the longest delay or the next change", async () => {
    for (const error of [ERRORS.unauthorized, ERRORS.storefrontNotConfigured, ERRORS.notConfigured]) {
      let failing = true;
      const h = harness({
        deliverWith: () => (failing ? { ok: false, status: null, error } : OK),
      });
      await h.notifier.notify({ products: [product(1)] });
      assert.deepEqual(h.pending(), [20], error);
      assert.equal(h.store.rows.length, 1, error);
      failing = false;
      await h.notifier.notify({ products: [product(2)] });
      assert.deepEqual(h.delivered.at(-1), { revision: 2, epoch: "e", products: [product(1), product(2)] });
    }
  });

  test("a new notifier delivers what an earlier one published but could not deliver", async () => {
    const store = createStore();
    const before = harness({
      store,
      deliverWith: () => ({ ok: false, status: 503, error: ERRORS.badStatus }),
    });
    await before.notifier.notify({ products: [product(1)] });
    await before.notifier.notify({ products: [product(2)] });
    before.notifier.stop();
    assert.deepEqual(before.pending(), []);

    const after = harness({ store });
    assert.deepEqual(await after.notifier.deliverPending("a restart"), OK);
    assert.deepEqual(after.delivered, [{ revision: 2, epoch: "e", products: [product(1), product(2)] }]);
    assert.equal(after.published.length, 0);
    assert.deepEqual(store.rows, []);
    assert.deepEqual(await after.notifier.deliverPending("a restart"), { ok: true, status: null });
    assert.equal(after.delivered.length, 1);
  });

  test("a publication made while a delivery is in flight stays pending after the acknowledgement", async () => {
    const h = harness();
    h.duringDelivery((body) => {
      if (body.revision === 1) h.store.record({ products: [product(2)] });
    });
    assert.deepEqual(await h.notifier.notify({ products: [product(1)] }), OK);
    assert.deepEqual(h.store.rows, [{ id: 2, revision: 2, epoch: "e", scope: { products: [product(2)] } }]);
    await h.notifier.deliverPending("a new order");
    assert.deepEqual(h.delivered, [
      { revision: 1, epoch: "e", products: [product(1)] },
      { revision: 2, epoch: "e", products: [product(2)] },
    ]);
    assert.deepEqual(h.store.rows, []);
  });

  test("the first delivery, its retries and the settle pass carry the whole published scope", async () => {
    let failing = true;
    const h = harness({
      deliverWith: () => (failing ? { ok: false, status: 502, error: ERRORS.badStatus } : OK),
    });
    const scope = { products: [product(1)], groups: ["fixture-group"] };
    h.store.record(scope);
    await h.notifier.deliverPending("a new order");
    failing = false;
    await h.fire(10);
    await h.fire(50);
    assert.deepEqual(h.delivered, [
      { revision: 1, epoch: "e", ...scope },
      { revision: 1, epoch: "e", ...scope },
      { revision: 1, epoch: "e", ...scope, settle: true },
    ]);
    assert.deepEqual(h.store.rows, []);
  });

  test("intents recorded after a commit are published before what is pending is delivered", async () => {
    const h = harness();
    const intents = [{ products: [product(5)] }, { products: [product(6)] }];
    const notifier = createStorefrontNotifier({
      publish: async (change) => h.store.record(change),
      publishRecorded: async () => {
        for (const intent of intents.splice(0)) h.store.record(intent);
        return false;
      },
      load: async () => h.store.load(),
      acknowledge: async (pending) => h.store.acknowledge(pending),
      deliver: async (body) => {
        h.delivered.push(body);
        return OK;
      },
      settleDelayMs: 0,
    });
    assert.deepEqual(await notifier.deliverPending("a restart"), OK);
    assert.deepEqual(h.delivered, [{ revision: 2, epoch: "e", products: [product(5), product(6)] }]);
    assert.deepEqual(h.store.rows, []);
    assert.deepEqual(await notifier.deliverPending("a restart"), { ok: true, status: null });
    assert.equal(h.store.revision, 2, "each stock move keeps a revision of its own");
  });

  test("a failure to read or acknowledge the pending refresh is retried, never lost", async () => {
    const h = harness();
    let broken = true;
    const notifier = createStorefrontNotifier({
      publish: async (change) => h.store.record(change),
      load: async () => {
        if (broken) throw new Error("connection lost");
        return h.store.load();
      },
      acknowledge: async () => {
        throw new Error("connection lost");
      },
      deliver: async (body) => {
        h.delivered.push(body);
        return OK;
      },
      log: (message) => h.logs.push(message),
      retryDelaysMs: [10],
      settleDelayMs: 0,
      setTimer: (callback, delay) => {
        const timer = { callback, delay, cleared: false };
        h.timers.push(timer);
        return timer;
      },
      clearTimer: (timer) => {
        timer.cleared = true;
      },
    });
    const result = await notifier.notify({ products: [product(1)] });
    assert.deepEqual(result, { ok: false, status: null, error: ERRORS.publishFailed });
    assert.match(h.logs[0], /could not be published or read: connection lost/);
    assert.deepEqual(h.pending(), [10]);
    broken = false;
    await h.fire(10);
    assert.deepEqual(h.delivered, [{ revision: 1, epoch: "e", products: [product(1)] }]);
    assert.match(h.logs.at(-1), /stays pending and is sent again/);
    assert.equal(h.store.rows.length, 1);
    assert.deepEqual(h.pending(), [10], "the acknowledgement is tried again");
  });

  test("a delivery whose acknowledgement failed is sent again and then forgotten", async () => {
    let failures = 1;
    const h = harness({
      acknowledgeWith: () => {
        if (failures-- > 0) throw new Error("canceling statement due to lock timeout");
      },
    });
    assert.deepEqual(await h.notifier.notify({ products: [product(1)] }), OK);
    assert.match(h.logs.at(-1), /stays pending and is sent again/);
    assert.equal(h.store.rows.length, 1);
    assert.deepEqual(h.pending(), [50, 10]);
    await h.fire(10);
    assert.deepEqual(
      h.delivered.map(({ revision }) => revision),
      [1, 1]
    );
    assert.deepEqual(h.store.rows, []);
    assert.deepEqual(h.pending(), [50, POLL]);
  });

  const scripted = ({ load, acknowledge, deliver }) => {
    const timers = [];
    const notifier = createStorefrontNotifier({
      publish: async () => {},
      load,
      acknowledge,
      deliver,
      log: () => {},
      retryDelaysMs: [10, 20, 40, 80],
      settleDelayMs: 0,
      pollMs: POLL,
      setTimer: (callback, delay) => {
        const timer = { callback, delay, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimer: (timer) => {
        timer.cleared = true;
      },
    });
    const pending = () => timers.filter((item) => !item.cleared && !item.fired).map((item) => item.delay);
    const fire = async () => {
      const [timer] = timers.filter((item) => !item.cleared && !item.fired);
      timer.fired = true;
      timer.callback();
      await notifier.idle();
    };
    return { notifier, pending, fire };
  };

  test("a pass with nothing to deliver ends a backoff, so the next failure is retried after the first delay", async () => {
    const world = { readFails: true, pending: null };
    const h = scripted({
      load: async () => {
        if (world.readFails) throw new Error("the database is unavailable");
        return world.pending;
      },
      acknowledge: async () => {},
      deliver: async () => ({ ok: false, status: 503, error: ERRORS.badStatus }),
    });
    await h.notifier.deliverPending("a restart");
    assert.deepEqual(h.pending(), [10]);
    await h.fire();
    assert.deepEqual(h.pending(), [20]);
    await h.fire();
    assert.deepEqual(h.pending(), [40]);
    world.readFails = false;
    await h.fire();
    assert.deepEqual(h.pending(), [POLL]);
    world.pending = { ids: [1], revision: 5, epoch: "e", scope: { all: true } };
    await h.fire();
    assert.deepEqual(h.pending(), [10]);
    h.notifier.stop();
  });

  test("an acknowledgement that keeps failing is retried on the growing backoff", async () => {
    const delivered = [];
    const h = scripted({
      load: async () => ({ ids: [1], revision: 5, epoch: "e", scope: { all: true } }),
      acknowledge: async () => {
        throw new Error("canceling statement due to lock timeout");
      },
      deliver: async (body) => {
        delivered.push(body.revision);
        return OK;
      },
    });
    await h.notifier.deliverPending("a stock move");
    const delays = [h.pending()];
    for (let step = 0; step < 4; step++) {
      await h.fire();
      delays.push(h.pending());
    }
    assert.deepEqual(delays, [[10], [20], [40], [80], [80]]);
    assert.deepEqual(delivered, [5, 5, 5, 5, 5]);
    h.notifier.stop();
  });

  test("a running notifier delivers, on a bounded interval, what another process left pending", async () => {
    const h = harness();
    assert.deepEqual(await h.notifier.deliverPending("a restart"), { ok: true, status: null });
    assert.deepEqual(h.pending(), [POLL]);
    // Another process published, then stopped before its delivery went out.
    h.store.record({ products: [product(1)] });
    h.store.record({ products: [product(2)] });
    await h.fire(POLL);
    assert.deepEqual(h.delivered, [{ revision: 2, epoch: "e", products: [product(1), product(2)] }]);
    assert.deepEqual(h.store.rows, []);
    assert.deepEqual(h.pending(), [50, POLL]);
    await h.fire(POLL);
    assert.equal(h.delivered.length, 1, "an idle look publishes and sends nothing");
    assert.deepEqual(h.pending(), [50, POLL]);
  });

  test("a pass that leaves work behind schedules the next one at once", async () => {
    let waiting = 3;
    const h = harness({
      publishRecorded: async (store) => {
        if (waiting > 0) {
          waiting -= 1;
          store.record({ products: [product(10 - waiting)] });
        }
        return waiting > 0;
      },
    });
    await h.notifier.deliverPending("a restart");
    assert.deepEqual(h.pending(), [50, 0]);
    await h.fire(0);
    assert.deepEqual(h.pending(), [50, 0]);
    await h.fire(0);
    assert.deepEqual(h.pending(), [50, POLL]);
    assert.deepEqual(
      h.delivered.map(({ revision }) => revision),
      [1, 2, 3]
    );

    const more = createStore();
    more.load = () =>
      more.rows.length === 0
        ? null
        : { ids: [more.rows[0].id], revision: more.rows[0].revision, epoch: "e", scope: more.rows[0].scope, more: more.rows.length > 1 };
    more.record({ products: [product(1)] });
    more.record({ products: [product(2)] });
    const paged = harness({ store: more });
    await paged.notifier.deliverPending("a restart");
    assert.deepEqual(paged.pending(), [50, 0]);
    await paged.fire(0);
    assert.deepEqual(paged.pending(), [50, POLL]);
    assert.deepEqual(more.rows, []);
  });

  test("a settle pass that fails is tried again a bounded number of times", async () => {
    const h = harness({
      deliverWith: (body) => (body.settle ? { ok: false, status: 503, error: ERRORS.badStatus } : OK),
    });
    await h.notifier.notify({ products: [product(1)] });
    await h.fire(50);
    assert.deepEqual(h.pending(), [POLL, 10]);
    await h.fire(10);
    assert.deepEqual(h.pending(), [POLL, 20]);
    await h.fire(20);
    assert.deepEqual(h.pending(), [POLL]);
    const settles = h.delivered.filter((body) => body.settle);
    assert.equal(settles.length, 3);
    for (const body of settles) assert.deepEqual(body, { revision: 1, epoch: "e", products: [product(1)], settle: true });
    assert.match(h.logs.at(-1), /settle pass/);

    const recovering = harness({
      deliverWith: (body) =>
        body.settle && recovering.delivered.filter((item) => item.settle).length === 1
          ? { ok: false, status: null, error: ERRORS.timeout }
          : OK,
    });
    await recovering.notifier.notify({ products: [product(1)] });
    await recovering.fire(50);
    await recovering.fire(10);
    assert.equal(recovering.delivered.filter((body) => body.settle).length, 2);
    assert.deepEqual(recovering.pending(), [POLL]);
  });

  test("one settle pass repeats the delivered scopes once", async () => {
    const h = harness();
    await h.notifier.notify({ products: [product(1)] });
    await h.notifier.notify({ products: [product(2)] });
    assert.deepEqual(h.pending(), [50, POLL]);
    await h.fire(50);
    assert.deepEqual(h.delivered.at(-1), {
      revision: 2,
      epoch: "e",
      products: [product(1), product(2)],
      settle: true,
    });
    assert.deepEqual(h.pending(), [POLL]);
    assert.equal(h.published.length, 2);
  });

  test("each delivery and settle pass the storefront accepted hands its scope to the page rebuild", async () => {
    const h = harness();
    await h.notifier.notify({ products: [product(1)] });
    assert.deepEqual(h.rebuilt, [{ products: [product(1)] }]);
    await h.notifier.notify({ all: true });
    assert.deepEqual(h.rebuilt.at(-1), { all: true });
    await h.fire(50);
    assert.equal(h.rebuilt.length, 3);
    assert.deepEqual(h.rebuilt.at(-1), { all: true });
    assert.deepEqual(h.rebuildOptions, [undefined, undefined, { settle: true }]);
  });

  test("a delivery or settle pass the storefront refused rebuilds nothing", async () => {
    let refuse = true;
    const h = harness({
      deliverWith: (body) =>
        refuse || body.settle ? { ok: false, status: 502, error: ERRORS.badStatus } : OK,
    });
    await h.notifier.notify({ products: [product(1)] });
    assert.deepEqual(h.rebuilt, []);
    refuse = false;
    await h.fire(10);
    assert.deepEqual(h.rebuilt, [{ products: [product(1)] }]);
    await h.fire(50);
    assert.equal(h.rebuilt.length, 1);
  });

  test("a delivery that ends after the stop rebuilds nothing", async () => {
    const h = harness();
    h.hold();
    const notified = h.notifier.notify({ products: [product(1)] });
    await sleep(5);
    assert.equal(h.delivered.length, 1);
    h.notifier.stop();
    h.release();
    await notified;
    assert.deepEqual(h.rebuilt, []);
  });

  test("stopping clears timers and answers waiting callers", async () => {
    const h = harness({ deliverWith: () => ({ ok: false, status: null, error: ERRORS.timeout }) });
    await h.notifier.notify({ all: true });
    assert.deepEqual(h.pending(), [10]);
    h.notifier.stop();
    assert.deepEqual(h.pending(), []);
    assert.deepEqual(await h.notifier.notify({ all: true }), {
      ok: false,
      status: null,
      error: ERRORS.notConfigured,
    });
  });
});

test("the product panel button is labelled as refreshing that product, in both admin languages", async () => {
  const { translations } = await import("../src/admin/storefront/translations.js");
  for (const locale of ["en", "uk"]) {
    const product = translations[locale]["storefront.refresh.button.product"];
    assert.ok(product && product !== translations[locale]["storefront.refresh.button"], locale);
    assert.ok(translations[locale]["storefront.refresh.success.product"], locale);
    assert.ok(translations[locale]["storefront.refresh.error.NOT_PUBLISHED"], locale);
  }
  const button = readFileSync(new URL("../src/admin/storefront/RefreshStorefrontButton.jsx", import.meta.url), "utf8");
  assert.match(button, /message\(documentId \? "button\.product" : "button"\)/);
  assert.match(button, /"NOT_PUBLISHED"/);
  const panel = readFileSync(new URL("../src/admin/storefront/StorefrontPanel.jsx", import.meta.url), "utf8");
  assert.match(panel, /<RefreshStorefrontButton fullWidth documentId=\{documentId\} \/>/);
});

describe("registerStorefrontMcpTool", () => {
  const strapiWith = (ai) => {
    const warnings = [];
    return { warnings, ai, log: { warn: (message) => warnings.push(message) } };
  };
  const { z } = require("@strapi/utils");

  test("registers a tool gated on updating products, with no input", () => {
    const registered = [];
    const strapi = strapiWith({ mcp: { registerTool: (tool) => registered.push(tool) } });
    assert.equal(registerStorefrontMcpTool(strapi), true);
    assert.equal(registered.length, 1);
    const [tool] = registered;
    assert.equal(tool.name, TOOL_NAME);
    assert.equal(tool.devModeOnly, undefined);
    assert.equal(tool.resolveInputSchema, undefined);
    assert.deepEqual(tool.auth.policies, [
      { action: "plugin::content-manager.explorer.update", subject: PRODUCT_UID },
    ]);
    assert.ok(tool.resolveOutputSchema().safeParse({ ok: false, status: null, error: "TIMEOUT" }).success);
    assert.deepEqual(strapi.warnings, []);
  });

  test("warns once and goes on when the MCP API is missing or changed", () => {
    const cases = [
      undefined,
      {},
      { mcp: {} },
      {
        mcp: {
          registerTool: () => {
            throw new Error("Cannot register tools after the MCP server has started.");
          },
        },
      },
    ];
    for (const ai of cases) {
      const strapi = strapiWith(ai);
      assert.equal(registerStorefrontMcpTool(strapi), false);
      assert.equal(strapi.warnings.length, 1);
      assert.match(strapi.warnings[0], /refresh_storefront is not registered/);
    }

    const strapi = strapiWith({ mcp: { registerTool: () => assert.fail("must not register") } });
    assert.equal(registerStorefrontMcpTool(strapi, { zod: null }), false);
    assert.equal(strapi.warnings.length, 1);

    const throwing = {
      log: { warn: () => {} },
      get ai() {
        throw new Error("no ai service");
      },
    };
    assert.equal(registerStorefrontMcpTool(throwing, { zod: z }), false);
  });
});

describe("storefront refresh in a running Strapi", () => {
  let stub;
  let app;
  let strapi;
  let f;
  let admin;

  before(async () => {
    stub = await startStub();
    app = await startStrapi({
      name: "storefront_refresh",
      listen: true,
      env: {
        MCP_ENABLED: "true",
        STOREFRONT_REVALIDATE_URL: stub.url,
        STOREFRONT_REVALIDATE_SECRET: SECRET,
        STOREFRONT_REVALIDATE_TIMEOUT_MS: "1200",
      },
    });
    strapi = app.strapi;
    f = createOrderFixtures(strapi);
    admin = await adminClient(strapi, app.url);
  });
  beforeEach(async () => {
    stub.reset();
    await strapi.db.connection(DELIVERY_TABLE).delete();
  });
  afterEach(async () => {
    await strapi.db.settleTransactionHooks();
    await storefrontNotifierIdle(strapi);
    stopStorefrontNotifier(strapi);
  });
  after(async () => {
    await app?.stop();
    await stub?.close();
  });

  // Commit hooks only start a delivery, so wait for the notifier as well.
  const settled = async () => {
    assert.equal(await strapi.db.settleTransactionHooks(5000), true);
    await storefrontNotifierIdle(strapi);
  };
  const noRefreshArrives = async () => {
    await settled();
    await sleep(200);
    assert.equal(stub.requests.length, 0);
  };

  const post = (path, headers = {}) =>
    fetch(`${app.url}${path}`, { method: "POST", headers });

  describe("admin route", () => {
    test("refuses requests without an admin session", async () => {
      assert.equal((await post("/storefront/refresh")).status, 401);
      assert.equal(
        (await post("/storefront/refresh", { authorization: `Bearer ${randomUUID()}` })).status,
        401
      );

      const { accessKey } = await strapi.service("admin::api-token").create({
        name: `full ${randomUUID()}`,
        type: "full-access",
        lifespan: null,
      });
      assert.equal(
        (await post("/storefront/refresh", { authorization: `Bearer ${accessKey}` })).status,
        401
      );

      const user = await strapi.db.query("plugin::users-permissions.user").create({
        data: { username: `u-${randomUUID()}`, email: `${randomUUID()}@example.com`, confirmed: true },
      });
      const jwt = strapi.plugin("users-permissions").service("jwt").issue({ id: user.id });
      assert.equal(
        (await post("/storefront/refresh", { authorization: `Bearer ${jwt}` })).status,
        401
      );

      for (const path of ["/api/storefront/refresh", "/api/storefront-refresh"]) {
        const { status } = await post(path, { authorization: `Bearer ${accessKey}` });
        assert.ok([404, 405].includes(status), path);
      }
      assert.equal(stub.requests.length, 0);
    });

    test("refuses an admin whose role cannot update products", async () => {
      const role = await strapi
        .service("admin::role")
        .create({ name: `no-products-${randomUUID()}`, description: "" });
      const limited = await adminClient(strapi, app.url, { role: role.id });
      const { status } = await limited("POST", "/storefront/refresh");
      assert.equal(status, 403);
      assert.equal(stub.requests.length, 0);
    });

    test("refreshes the whole storefront for a super admin", async () => {
      const before = await readCatalogState(strapi);
      const { status, body } = await admin("POST", "/storefront/refresh");
      assert.equal(status, 200);
      assert.deepEqual(body, {
        data: { ok: true, status: 200, revalidatedAt: "2026-12-01T10:00:00.000Z" },
      });
      assert.deepEqual(stub.requests, [
        { method: "POST", path: "/api/revalidate", authorization: `Bearer ${SECRET}` },
      ]);
      const after = await readCatalogState(strapi);
      assert.equal(after.revision, before.revision + 1);
      assert.deepEqual(stub.requests[0].body, {
        revision: after.revision,
        epoch: after.epoch,
        all: true,
      });
      assert.deepEqual(after.all, [after.revision, Date.parse(after.publishedAt)]);
    });

    test("reports a storefront failure in the body, not as an admin 401", async () => {
      stub.status(401);
      const { status, body } = await admin("POST", "/storefront/refresh");
      assert.equal(status, 200);
      assert.deepEqual(body, { data: { ok: false, status: 401, error: ERRORS.unauthorized } });
    });
  });

  describe("product media changes", () => {
    const identity = ({ odId, compositeId }) => ({ odId: Number(odId), compositeId });
    const scopedBodies = () =>
      stub.requests.map(({ body }) => body).filter((body) => body && !body.settle);
    const updateFile = (id, data) => strapi.plugin("upload").service("upload").updateFileInfo(id, data);
    const stored = new Map();
    let provider;
    before(async () => {
      const plugin = strapi.plugin("upload");
      provider = plugin.provider;
      plugin.provider = {
        ...provider,
        checkFileSize: async () => {},
        async uploadStream(file) {
          const chunks = [];
          for await (const chunk of file.stream) chunks.push(chunk);
          file.url = `/test/${file.hash}${file.ext}`;
          stored.set(file.url, Buffer.concat(chunks));
        },
        async delete() {},
      };
      plugin.provider.upload = undefined;
    });
    after(() => {
      strapi.plugin("upload").provider = provider;
    });
    const replaceFile = async (id) => {
      const directory = mkdtempSync(join(tmpdir(), "media-replace-"));
      const filepath = join(directory, "new.png");
      writeFileSync(
        filepath,
        await sharp({ create: { width: 40, height: 40, channels: 3, background: "#3366cc" } }).png().toBuffer()
      );
      try {
        return await strapi.plugin("upload").service("upload").replace(id, {
          data: { fileInfo: {} },
          file: { filepath, originalFilename: "new.png", mimetype: "image/png", size: statSync(filepath).size },
        });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    };

    const productShowing = async (field) => {
      const product = await f.catalog.coal();
      const image = await createTestImage(strapi, `${field}-${randomUUID()}.png`);
      await strapi.documents(PRODUCT_UID).update({
        documentId: product.documentId,
        locale: "uk",
        data: { [field]: field === "gallery" ? [image.id] : image.id },
        status: "published",
      });
      await settled();
      stub.reset();
      return { product, image };
    };

    for (const field of ["previewImage", "gallery"]) {
      test(`a replaced ${field} image refreshes the pages of the products that show it`, async () => {
        const { product, image } = await productShowing(field);
        const other = await f.catalog.coal();
        if (field === "gallery") {
          await strapi.documents(PRODUCT_UID).update({
            documentId: other.documentId,
            locale: "uk",
            data: { gallery: [image.id] },
            status: "published",
          });
        }
        await settled();
        stub.reset();

        const updated = await replaceFile(image.id);
        await settled();

        assert.equal(updated.id, image.id);
        assert.ok(Date.parse(updated.updatedAt) > Date.parse(image.updatedAt));
        const expected = [product, ...(field === "gallery" ? [other] : [])].map(identity);
        const [body, ...rest] = scopedBodies();
        assert.deepEqual(rest, []);
        assert.deepEqual(
          body.products.map(identity).sort((a, b) => a.compositeId.localeCompare(b.compositeId)),
          expected.sort((a, b) => a.compositeId.localeCompare(b.compositeId))
        );
        assert.equal(body.all, undefined);
        assert.equal(await loadPending(strapi), null);
      });
    }

    test("an image only a draft product shows does not refresh the site", async () => {
      const product = await f.catalog.coal();
      const image = await createTestImage(strapi, `draft-only-${randomUUID()}.png`);
      await strapi.documents(PRODUCT_UID).update({ documentId: product.documentId, locale: "uk", data: { previewImage: image.id } });
      await settled();
      stub.reset();

      await updateFile(image.id, { alternativeText: "draft only" });

      await noRefreshArrives();
    });

    const SITE_MEDIA = [
      ["api::brand.brand", "logo", () => ({ name: `Brand ${randomUUID()}`, slug: `brand-${randomUUID()}` })],
      ["api::type.type", "logo", () => ({ slug: `type-${randomUUID()}` }), "uk"],
      ["api::subtype.subtype", "logo", () => ({ name: "Subtype", slug: `subtype-${randomUUID().slice(0, 8)}` }), "uk"],
      ["api::color.color", "imageColor", () => ({ name: `Colour ${randomUUID()}` })],
      [
        "api::article.article",
        "cover",
        () => ({ title: "Article", slug: `article-${randomUUID()}`, metaDescription: "A short article about hookah bowls, written for the storefront refresh test, long enough for the schema.", body: "Text", category: "general", publishedOn: "2026-12-01" }),
        "uk",
      ],
    ];
    const fullRefreshes = () => scopedBodies().filter((body) => body.all === true);

    for (const [uid, field, data, locale] of SITE_MEDIA) {
      test(`an image a published ${uid.split(".").pop()} shows as its ${field} refreshes the whole site once`, async () => {
        const image = await createTestImage(strapi, `${field}-${randomUUID()}.png`);
        await strapi.documents(uid).create({ ...(locale && { locale }), data: { ...data(), [field]: image.id }, status: "published" });
        await settled();
        stub.reset();

        await updateFile(image.id, { alternativeText: "new logo" });
        await settled();

        assert.equal(fullRefreshes().length, 1);
        assert.equal(scopedBodies().length, 1);
      });
    }

    test("an image a draft brand shows does not refresh the site", async () => {
      const image = await createTestImage(strapi, `draft-logo-${randomUUID()}.png`);
      await strapi.documents("api::brand.brand").create({ data: { name: `Draft ${randomUUID()}`, slug: `draft-${randomUUID()}`, logo: image.id } });
      await settled();
      stub.reset();

      await updateFile(image.id, { alternativeText: "draft logo" });

      await noRefreshArrives();
    });

    test("an image a product and a brand both show sends one full refresh, not a product one too", async () => {
      const { image } = await productShowing("previewImage");
      await strapi.documents("api::brand.brand").create({ data: { name: `Shared ${randomUUID()}`, slug: `shared-${randomUUID()}`, logo: image.id }, status: "published" });
      await settled();
      stub.reset();

      await updateFile(image.id, { alternativeText: "shared" });
      await settled();

      assert.equal(scopedBodies().length, 1);
      assert.equal(scopedBodies()[0].all, true);
    });

    test("a failed site lookup never fails the media update", async () => {
      const image = await createTestImage(strapi, `lookup-${randomUUID()}.png`);
      await settled();
      stub.reset();
      const warnings = captureWarnings();
      const query = strapi.db.query.bind(strapi.db);
      strapi.db.query = (uid) => {
        if (uid === "api::brand.brand") throw new Error("brand lookup failed");
        return query(uid);
      };
      try {
        const updated = await updateFile(image.id, { alternativeText: "still saved" });
        assert.equal(updated.alternativeText, "still saved");
        await settled();
      } finally {
        strapi.db.query = query;
        warnings.restore();
      }
      assert.ok(warnings.warnings.some((line) => /media change was not scheduled: brand lookup failed/.test(line)));
    });

    test(
      "a lookup that fails in SQL leaves the replace committed",
      { skip: dialect !== "postgres" && "a failed statement aborts the transaction on PostgreSQL only" },
      async () => {
        const image = await createTestImage(strapi, `sql-lookup-${randomUUID()}.png`);
        const before = await strapi.db.connection("files").where({ id: image.id }).first();
        await settled();
        stub.reset();
        const warnings = captureWarnings();
        const query = strapi.db.query.bind(strapi.db);
        strapi.db.query = (uid) =>
          uid === "api::brand.brand"
            ? { findOne: () => strapi.db.transaction(({ trx }) => trx.raw("select 1 / 0")) }
            : query(uid);
        let replaced;
        try {
          replaced = await replaceFile(image.id);
          await settled();
        } finally {
          strapi.db.query = query;
          warnings.restore();
        }

        const row = await strapi.db.connection("files").where({ id: image.id }).first();
        assert.notEqual(row.hash, before.hash);
        assert.equal(row.hash, replaced.hash);
        assert.equal(row.url, replaced.url);
        assert.ok(stored.has(row.url));
        assert.ok(warnings.warnings.some((line) => /media change was not scheduled: .*division by zero/.test(line)));
      }
    );

    test("an image no published product shows does not refresh the site", async () => {
      const image = await createTestImage(strapi, `unused-${randomUUID()}.png`);
      await settled();
      stub.reset();

      await updateFile(image.id, { alternativeText: "unused" });

      await noRefreshArrives();
    });

    test("a failed lookup or delivery never fails the media update", async () => {
      const { image } = await productShowing("previewImage");
      stub.status(502);
      const updated = await updateFile(image.id, { alternativeText: "storefront down" });
      assert.equal(updated.alternativeText, "storefront down");
      await settled();
      stub.reset();

      const warnings = captureWarnings();
      const query = strapi.db.query.bind(strapi.db);
      strapi.db.query = (uid) => {
        if (uid === PRODUCT_UID) throw new Error("lookup failed");
        return query(uid);
      };
      try {
        const again = await updateFile(image.id, { alternativeText: "lookup down" });
        assert.equal(again.alternativeText, "lookup down");
        await settled();
      } finally {
        strapi.db.query = query;
        warnings.restore();
      }
      assert.ok(warnings.warnings.some((line) => /media change was not scheduled: lookup failed/.test(line)));
    });

    test("the admin refresh for a product that is not published says so and refreshes nothing", async () => {
      const draft = await f.createProduct({ name: "Draft coal", publish: false });
      await settled();
      stub.reset();

      const { status, body } = await admin("POST", "/storefront/refresh", { documentId: draft.documentId });
      await noRefreshArrives();

      assert.equal(status, 200);
      assert.deepEqual(body, { data: { ok: false, error: "NOT_PUBLISHED" } });
    });

    test("the admin refresh for one product refreshes only that product", async () => {
      const product = await f.catalog.coal();
      await settled();
      stub.reset();

      const { status, body } = await admin("POST", "/storefront/refresh", { documentId: product.documentId });
      await settled();

      assert.equal(status, 200);
      assert.equal(body.data.ok, true);
      const [first] = scopedBodies();
      assert.deepEqual(first.products.map(identity), [identity(product)]);
      assert.equal(first.all, undefined);
    });
  });

  const captureWarnings = () => {
    const warnings = [];
    const warn = strapi.log.warn;
    strapi.log.warn = (...args) => warnings.push(args.join(" "));
    return { warnings, restore: () => (strapi.log.warn = warn) };
  };

  const postgresOnly = { skip: dialect !== "postgres" && "table locks need PostgreSQL" };

  // What an order publishes for a product without a type and a brand.
  const stockMove = (list, { odId, compositeId }) => ({
    products: [{ odId, compositeId }],
    lists: [list],
    stockLists: [list],
    stockProducts: [odId],
  });

  describe("order creation", () => {
    test("a committed create refreshes once, after the order and its stock are saved", async () => {
      const coal = await f.catalog.coal();
      await settled();
      stub.reset();
      const seen = [];
      stub.onRequest(async () => {
        const latest = await f.orders().orderBy("id", "desc").first();
        seen.push({ id: latest.id, reserved: Boolean(latest.stock_reserved), stock: await f.stock(coal) });
      });
      const before = await readCatalogState(strapi);
      const order = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
      const committed = await readCatalogState(strapi);
      assert.equal(committed.revision, before.revision + 1, "the publication commits with the order");
      await settled();
      assert.equal(stub.requests.length, 1);
      assert.deepEqual(seen, [{ id: order.id, reserved: true, stock: [1, 1, 1, 1] }]);
      const state = await readCatalogState(strapi);
      assert.equal(state.revision, committed.revision, "the delivery publishes nothing more");
      assert.equal(await loadPending(strapi), null, "the storefront acknowledged the refresh");
      assert.deepEqual(stub.requests[0].body, {
        revision: state.revision,
        epoch: state.epoch,
        ...stockMove("coal", coal),
      });
      const entry = [state.revision, Date.parse(state.publishedAt)];
      assert.deepEqual(state.lists, entry);
      assert.deepEqual(state.scopes[`c:${coal.compositeId}`], entry);
      assert.deepEqual(state.scopes[`n:${coal.odId}`], entry);
    });

    test("an order line kept under a historical number refreshes the product that moved", async () => {
      const coal = await f.catalog.coal();
      await settled();
      stub.reset();
      const historical = `${coal.odId + 7000}-renamed`;
      await f.products().where("document_id", coal.documentId).update({ composite_id: historical });
      await f.createOrder([{ compositeId: historical, quantity: 1 }]);
      await settled();
      assert.deepEqual(stub.requests[0].body.products, [{ odId: coal.odId, compositeId: historical }]);
      const state = await readCatalogState(strapi);
      for (const key of [`n:${coal.odId}`, `n:${coal.odId + 7000}`, `c:${historical}`]) {
        assert.equal(state.scopes[key][0], state.revision, key);
      }
    });

    test("no refresh when a create fails, reserves nothing or is rolled back", async () => {
      const coal = await f.catalog.coal();
      const key = `key-${randomUUID()}`;
      await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }], { idempotencyKey: key });
      await settled();
      stub.reset();
      const orders = await f.orderCount();
      const { revision } = await readCatalogState(strapi);

      await assert.rejects(
        f.createOrder([{ compositeId: coal.compositeId, quantity: 5 }]),
        (error) => error.details?.code === "OUT_OF_STOCK"
      );
      await assert.rejects(
        f.createOrder([{ compositeId: coal.compositeId, quantity: 0 }]),
        (error) => error.details?.code === "INVALID_ORDER"
      );
      await assert.rejects(
        f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }], { idempotencyKey: key })
      );
      await assert.rejects(
        strapi.db.transaction(async () => {
          await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
          throw new Error("roll back the caller");
        }),
        /roll back the caller/
      );
      assert.equal(await f.orderCount(), orders);
      assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);

      const cancelled = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }], {
        orderStatus: CANCELLED,
      });
      assert.equal(await f.isReserved(cancelled), false);
      await noRefreshArrives();
      assert.equal((await readCatalogState(strapi)).revision, revision, "nothing was published");
      assert.equal(await loadPending(strapi), null);
    });

    test(
      "an order does not wait long for a busy catalog state, and its stock move is published after the commit",
      { skip: dialect !== "postgres" && "row locks need PostgreSQL" },
      async () => {
        const { Client } = require("pg");
        const coal = await f.catalog.coal();
        await settled();
        stub.reset();
        const before = await readCatalogState(strapi);
        const holder = new Client({ connectionString: process.env.DATABASE_URL });
        await holder.connect();
        const { warnings, restore } = captureWarnings();
        let createMs;
        try {
          await holder.query("begin");
          await holder.query("select * from storefront_catalog_state where id = 1 for update");
          const startedAt = Date.now();
          const order = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
          createMs = Date.now() - startedAt;
          assert.equal(await f.isReserved(order), true);
          assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
          const [intent, ...others] = await strapi.db.connection(DELIVERY_TABLE).select();
          assert.deepEqual(others, []);
          assert.equal(intent.revision, null, "the move is kept as an intent");
          assert.equal(intent.order_id, order.id, "the intent names its order");
          assert.deepEqual(JSON.parse(intent.scope), stockMove("coal", coal));
          await sleep(300);
          assert.equal(stub.requests.length, 0);
          await holder.query("commit");
          await settled();
        } finally {
          await holder.end();
          restore();
        }
        assert.ok(createMs < 1500, `the create took ${createMs} ms`);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /publication after a new order waits for the commit: .*(lock|statement) timeout/);
        const state = await readCatalogState(strapi);
        assert.equal(state.revision, before.revision + 1);
        assert.deepEqual(stub.requests.map(({ body }) => body), [
          {
            revision: state.revision,
            epoch: state.epoch,
            ...stockMove("coal", coal),
          },
        ]);
        assert.equal(await loadPending(strapi), null);
        assert.deepEqual(await strapi.db.connection(DELIVERY_TABLE).select(), []);
      }
    );

    test(
      "an order is not held up by a pending publication that another transaction holds",
      { skip: dialect !== "postgres" && "row locks need PostgreSQL" },
      async () => {
        const { Client } = require("pg");
        const coal = await f.catalog.coal();
        const bamboo = await f.catalog.bamboo();
        await settled();
        stub.status(503, { error: "busy" });
        await f.createOrder([{ compositeId: bamboo.compositeId, quantity: 1 }]);
        await settled();
        stub.reset();
        const [held] = await strapi.db.connection(DELIVERY_TABLE).select("id");
        const holder = new Client({ connectionString: process.env.DATABASE_URL });
        await holder.connect();
        let createMs;
        try {
          await holder.query("begin");
          await holder.query(`select * from ${DELIVERY_TABLE} where id = $1 for update`, [held.id]);
          const before = await readCatalogState(strapi);
          const startedAt = Date.now();
          await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
          createMs = Date.now() - startedAt;
          assert.equal((await readCatalogState(strapi)).revision, before.revision + 1, "published with the order");
          await sleep(300);
          await holder.query("commit");
          await settled();
        } finally {
          await holder.end();
        }
        assert.ok(createMs < 1000, `the create took ${createMs} ms`);
        assert.deepEqual(stub.requests.at(-1).body.products, [
          { odId: bamboo.odId, compositeId: bamboo.compositeId },
          { odId: coal.odId, compositeId: coal.compositeId },
        ]);
        assert.equal(await loadPending(strapi), null);
      }
    );

    test("a pending publication is delivered with the scope it was stored with", async () => {
      const scope = { products: [{ odId: 4, compositeId: "4-a" }], groups: ["fixture-group"] };
      await strapi.db.connection(DELIVERY_TABLE).insert({
        revision: 5,
        epoch: "fixture",
        scope: JSON.stringify(scope),
        created_at: new Date(),
      });
      assert.equal((await deliverStorefront(strapi, { reason: "a test" })).ok, true);
      assert.deepEqual(stub.requests.map(({ body }) => body), [{ revision: 5, epoch: "fixture", ...scope }]);
      assert.equal(await loadPending(strapi), null);
    });

    test("an order whose listings cannot be read is kept and refreshes every listing", postgresOnly, async () => {
      const { Client } = require("pg");
      const coal = await f.catalog.coal();
      await settled();
      stub.reset();
      const holder = new Client({ connectionString: process.env.DATABASE_URL });
      await holder.connect();
      const { warnings, restore } = captureWarnings();
      let order;
      try {
        await holder.query("begin");
        await holder.query(`lock table ${strapi.db.metadata.get("api::type.type").tableName} in access exclusive mode`);
        order = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
      } finally {
        await holder.query("rollback");
        await holder.end();
        restore();
      }
      assert.equal(await f.isReserved(order), true);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /listings of a new order could not be read, so every listing is refreshed: .*timeout/);
      await settled();
      const { revision, epoch } = await readCatalogState(strapi);
      assert.deepEqual(stub.requests.map(({ body }) => body), [
        { revision, epoch, products: [{ odId: coal.odId, compositeId: coal.compositeId }] },
      ]);
    });

    test("stock moves the storefront missed go out together with the latest revision", async () => {
      const coal = await f.catalog.coal();
      const bamboo = await f.catalog.bamboo();
      await settled();
      stub.reset();
      stub.respondWith((_request, response) => {
        response.writeHead(503, { "content-type": "text/plain" });
        response.end("temporarily unavailable");
      });
      const { warnings, restore } = captureWarnings();
      try {
        await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
        await settled();
        await f.createOrder([{ compositeId: bamboo.compositeId, quantity: 1 }]);
        await settled();
      } finally {
        restore();
      }
      assert.deepEqual(warnings, [
        "Storefront refresh after a new order failed: BAD_STATUS (HTTP 503)",
        "Storefront refresh after a new order failed: BAD_STATUS (HTTP 503)",
      ]);
      const state = await readCatalogState(strapi);
      const coalMove = stockMove("coal", coal);
      const bothMoves = mergeChanges(coalMove, stockMove("tobacco", bamboo));
      assert.deepEqual(stub.requests.map(({ body }) => body), [
        { revision: state.revision - 1, epoch: state.epoch, ...coalMove },
        { revision: state.revision, epoch: state.epoch, ...bothMoves },
      ]);

      // A new notifier, as after a restart, finds the refresh in the database.
      stopStorefrontNotifier(strapi);
      stub.reset();
      assert.equal((await deliverStorefront(strapi, { reason: "a restart" })).ok, true);
      assert.deepEqual(stub.requests.map(({ body }) => body), [
        { revision: state.revision, epoch: state.epoch, ...bothMoves },
      ]);
      assert.equal(await loadPending(strapi), null);
      assert.equal((await readCatalogState(strapi)).revision, state.revision);

      await f.createOrder([{ compositeId: bamboo.compositeId, quantity: 1 }]);
      await settled();
      assert.deepEqual(stub.requests.at(-1).body.products, stockMove("tobacco", bamboo).products);
    });

    test("a failing or hanging refresh neither delays nor changes the create", async () => {
      const coal = await f.catalog.coal();
      await settled();
      stub.reset();
      const { warnings, restore } = captureWarnings();
      try {
        stub.onRequest(() => sleep(2500));
        const startedAt = Date.now();
        const order = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
        assert.ok(Date.now() - startedAt < 1000, "the create waited for the storefront");
        assert.ok(order.id);
        assert.equal(await f.isReserved(order), true);
        await settled();

        stub.reset();
        stub.status(500);
        const second = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
        assert.equal(await f.isReserved(second), true);
        await settled();
      } finally {
        restore();
      }
      assert.deepEqual(await f.stock(coal), [0, 0, 0, 0]);
      assert.deepEqual(warnings, [
        "Storefront refresh after a new order failed: TIMEOUT",
        "Storefront refresh after a new order failed: BAD_STATUS (HTTP 500)",
      ]);
    });

    test("orders still save when the transaction offers no commit hook", async () => {
      const coal = await f.catalog.coal();
      await settled();
      stub.reset();
      const transaction = strapi.db.transaction;
      strapi.db.transaction = (cb) => {
        const fromOrderStock = new Error().stack.includes("order-stock.js");
        return cb && fromOrderStock
          ? transaction.call(strapi.db, (params) => cb({ ...params, onCommit: undefined }))
          : transaction.call(strapi.db, cb);
      };
      const { warnings, restore } = captureWarnings();
      try {
        const order = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
        assert.equal(await f.isReserved(order), true);
        await f.updateOrder(order, { orderStatus: CANCELLED });
        assert.equal(await f.statusOf(order), CANCELLED);
      } finally {
        strapi.db.transaction = transaction;
        restore();
      }
      assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
      assert.equal(warnings.length, 2);
      for (const warning of warnings) assert.match(warning, /was not scheduled/);
      await noRefreshArrives();
    });
  });

  describe("durable stock moves", () => {
    const { Client } = require("pg");

    const lockDeliveries = async () => {
      const holder = new Client({ connectionString: process.env.DATABASE_URL });
      await holder.connect();
      await holder.query("begin");
      await holder.query(`lock table ${DELIVERY_TABLE} in share mode`);
      return holder;
    };

    test("an order whose stock move cannot be recorded is refused and moves nothing", postgresOnly, async () => {
      const coal = await f.catalog.coal();
      await settled();
      stub.reset();
      const before = await readCatalogState(strapi);
      const orders = await f.orderCount();
      const { warnings, restore } = captureWarnings();
      const holder = await lockDeliveries();
      let createMs;
      try {
        const startedAt = Date.now();
        await assert.rejects(
          f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]),
          (error) => error.details?.code === "STOCK_BUSY"
        );
        createMs = Date.now() - startedAt;
      } finally {
        await holder.query("rollback");
        await holder.end();
        restore();
      }
      assert.ok(createMs < 2500, `the create took ${createMs} ms`);
      assert.equal(await f.orderCount(), orders);
      assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
      assert.equal((await readCatalogState(strapi)).revision, before.revision);
      assert.deepEqual(await strapi.db.connection(DELIVERY_TABLE).select(), []);
      assert.match(warnings.join("\n"), /publication after a new order waits for the commit/);
      await noRefreshArrives();
    });

    test("an order waits a moment for its stock move record, then keeps it", postgresOnly, async () => {
      const coal = await f.catalog.coal();
      await settled();
      stub.reset();
      const before = await readCatalogState(strapi);
      const holder = await lockDeliveries();
      const { restore } = captureWarnings();
      const released = sleep(600).then(() => holder.query("commit"));
      let order;
      try {
        order = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
      } finally {
        await released;
        await holder.end();
        restore();
      }
      assert.equal(await f.isReserved(order), true);
      assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
      await settled();
      const state = await readCatalogState(strapi);
      assert.equal(state.revision, before.revision + 1);
      assert.deepEqual(stub.requests.map(({ body }) => body), [
        {
          revision: state.revision,
          epoch: state.epoch,
          ...stockMove("coal", coal),
        },
      ]);
      assert.deepEqual(await strapi.db.connection(DELIVERY_TABLE).select(), []);
    });

    test("a running Strapi delivers what another process left pending, without a change of its own", async () => {
      const poll = strapi.config.get("storefront.deliveryPollMs");
      strapi.config.set("storefront.deliveryPollMs", 100);
      try {
        stopStorefrontNotifier(strapi);
        assert.deepEqual(await deliverStorefront(strapi, { reason: "a restart" }), { ok: true, status: null });
        // Another process published this stock move, then stopped before it was delivered.
        const { state } = await publishForDelivery(strapi, { products: [{ odId: 61, compositeId: "61-left" }] });
        for (let attempt = 0; attempt < 100 && stub.requests.length === 0; attempt += 1) await sleep(20);
        await storefrontNotifierIdle(strapi);
        assert.deepEqual(stub.requests.map(({ body }) => body), [
          { revision: state.revision, epoch: state.epoch, products: [{ odId: 61, compositeId: "61-left" }] },
        ]);
        assert.equal(await loadPending(strapi), null);
      } finally {
        stopStorefrontNotifier(strapi);
        strapi.config.set("storefront.deliveryPollMs", poll);
      }
    });
  });

  describe("bong and pod entries and filter records", () => {
    const ENTRIES = [
      ["api::bong.bong", { name: "Refresh bong", material: "glass", heightCm: 25 }, { material: "metal" }],
      ["api::pod.pod", { name: "Refresh pod", batteryMah: 650 }, { batteryMah: 700 }],
      ["api::filter.filter", { page: "bong", filter: { brand: true } }, { filter: { brand: false } }],
    ];

    // The storefront is told about a full publication, and nothing stays pending once it answers.
    const delivers = async (count, operation) => {
      await settled();
      stub.reset();
      const before = await readCatalogState(strapi);
      const result = await operation();
      await settled();
      const after = await readCatalogState(strapi);
      assert.equal(after.revision - before.revision, count);
      assert.deepEqual(
        stub.requests.map(({ body }) => body),
        count ? [{ revision: after.revision, epoch: after.epoch, all: true }] : []
      );
      assert.equal(await loadPending(strapi), null);
      return result;
    };

    for (const [uid, data, edit] of ENTRIES) {
      test(`${uid}: publications, withdrawals and deletions of live entries refresh, drafts do not`, async () => {
        const documents = strapi.documents(uid);
        const { documentId } = await delivers(0, () => documents.create({ locale: "uk", data }));
        const ref = { documentId, locale: "uk" };
        await delivers(1, () => documents.publish(ref));
        await delivers(0, () => documents.update({ ...ref, data: edit }));
        await delivers(0, () =>
          assert.rejects(
            strapi.db.transaction(async () => {
              await documents.publish(ref);
              throw new Error("undo the publication");
            }),
            /undo the publication/
          )
        );
        await delivers(1, () => documents.update({ ...ref, status: "published", data: edit }));
        await delivers(1, () => documents.unpublish(ref));
        await delivers(0, () => documents.delete(ref));
        const live = await delivers(1, () => documents.create({ locale: "uk", status: "published", data }));
        await delivers(1, () => documents.delete({ documentId: live.documentId, locale: "uk" }));
      });

      test(`${uid}: a publication the storefront missed stays pending until it is delivered`, async () => {
        await settled();
        stub.status(502);
        const created = await strapi.documents(uid).create({ locale: "uk", status: "published", data });
        await settled();
        const pending = await loadPending(strapi);
        const state = await readCatalogState(strapi);
        assert.deepEqual(
          { revision: pending?.revision, scope: pending?.scope },
          { revision: state.revision, scope: { all: true } }
        );
        stub.reset();
        assert.equal((await deliverStorefront(strapi, { reason: "a retry" })).ok, true);
        assert.deepEqual(stub.requests.map(({ body }) => body), [
          { revision: state.revision, epoch: state.epoch, all: true },
        ]);
        assert.equal(await loadPending(strapi), null);
        await strapi.documents(uid).delete({ documentId: created.documentId, locale: "uk" });
      });
    }
  });

  describe("order status changes", () => {
    const orderOf = async (quantity = 1) => {
      const coal = await f.catalog.coal();
      const order = await f.createOrder([{ compositeId: coal.compositeId, quantity }], {
        phoneNumber: "+380000000000",
      });
      await settled();
      stub.reset();
      return { coal, order };
    };

    test("cancel and restore refresh once each, after the order is saved", async () => {
      const { coal, order } = await orderOf();
      await settled();
      const seen = [];
      stub.onRequest(async () => {
        seen.push({ status: await f.statusOf(order), stock: await f.stock(coal) });
      });

      const revision = async () => (await readCatalogState(strapi)).revision;
      const created = await revision();
      await f.updateOrder(order, { orderStatus: CANCELLED });
      await settled();
      assert.equal(stub.requests.length, 1);
      assert.deepEqual(seen, [{ status: CANCELLED, stock: [2, 2, 2, 2] }]);
      assert.deepEqual(stub.requests[0].body.products, [
        { odId: coal.odId, compositeId: coal.compositeId },
      ]);
      assert.equal(await revision(), created + 1);
      assert.equal(stub.requests[0].body.revision, created + 1);

      await f.updateOrder(order, { orderStatus: CANCELLED });
      await f.updateOrder(order, { address: "New address" });
      await settled();
      assert.equal(stub.requests.length, 1);
      assert.equal(await revision(), created + 1);

      await f.updateOrder(order, { orderStatus: PROCESSING });
      await settled();
      assert.equal(stub.requests.length, 2);
      assert.deepEqual(seen[1], { status: PROCESSING, stock: [1, 1, 1, 1] });
      assert.equal(await revision(), created + 2);
      assert.equal(stub.requests[1].body.revision, created + 2);
      assert.equal(await loadPending(strapi), null);
    });

    test("no refresh when the change is rolled back", async () => {
      const { coal, order } = await orderOf(2);
      await f.updateOrder(order, { orderStatus: CANCELLED });
      await settled();
      stub.reset();

      const other = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
      await settled();
      stub.reset();
      const { revision } = await readCatalogState(strapi);
      await assert.rejects(f.updateOrder(order, { orderStatus: PROCESSING }), /Cannot restore the order/);
      assert.equal(await f.statusOf(order), CANCELLED);

      await assert.rejects(
        strapi.db.transaction(async () => {
          await f.updateOrder(other, { orderStatus: CANCELLED });
          throw new Error("roll back the caller");
        }),
        /roll back the caller/
      );
      await noRefreshArrives();
      assert.equal(await f.isReserved(other), true);
      assert.deepEqual(await f.stock(coal), [1, 1, 1, 1]);
      assert.equal((await readCatalogState(strapi)).revision, revision);
      assert.equal(await loadPending(strapi), null);
    });

    test("a failing refresh is only logged and never holds the order update", async () => {
      const { coal, order } = await orderOf();
      const { warnings, restore } = captureWarnings();
      try {
        stub.onRequest(() => sleep(2500));
        const startedAt = Date.now();
        await f.updateOrder(order, { orderStatus: CANCELLED });
        assert.ok(Date.now() - startedAt < 1000, "the update waited for the storefront");
        assert.equal(await f.statusOf(order), CANCELLED);
        assert.deepEqual(await f.stock(coal), [2, 2, 2, 2]);
        await settled();

        stub.reset();
        stub.status(500);
        await f.updateOrder(order, { orderStatus: PROCESSING });
        await settled();
        assert.equal(await f.statusOf(order), PROCESSING);
      } finally {
        restore();
      }
      assert.deepEqual(warnings, [
        "Storefront refresh after an order status change failed: TIMEOUT",
        "Storefront refresh after an order status change failed: BAD_STATUS (HTTP 500)",
      ]);
    });
  });

  describe("MCP tool", () => {
    const tokenFor = async (actions, subject) => {
      const owner = await strapi.db
        .query("admin::user")
        .findOne({ where: { email: { $startsWith: "admin-" } } });
      const superAdmin = await strapi.service("admin::role").getSuperAdmin();
      const granted = await strapi.db
        .query("admin::permission")
        .findMany({ where: { role: superAdmin.id, subject } });
      const { accessKey } = await strapi.service("admin::api-token-admin").create(
        {
          name: `mcp ${randomUUID()}`,
          description: "",
          lifespan: null,
          adminPermissions: actions.map((action) => ({
            action,
            subject,
            properties: granted.find((permission) => permission.action === action)?.properties ?? {},
            conditions: [],
          })),
        },
        owner
      );
      return accessKey;
    };

    const mcp = async (token, method, params = {}) => {
      const response = await fetch(`${app.url}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
          "mcp-protocol-version": "2025-06-18",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const text = await response.text();
      const payload =
        text
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5))
          .join("") || text;
      return JSON.parse(payload);
    };

    const toolNames = async (token) =>
      (await mcp(token, "tools/list")).result.tools.map((tool) => tool.name);

    test("is listed and runs for a token that can update products", async () => {
      const token = await tokenFor(["plugin::content-manager.explorer.update"], PRODUCT_UID);
      const tools = (await mcp(token, "tools/list")).result.tools;
      const tool = tools.find((item) => item.name === TOOL_NAME);
      assert.ok(tool, JSON.stringify(tools.map((item) => item.name)));
      assert.deepEqual(Object.keys(tool.inputSchema.properties ?? {}), []);

      const { result } = await mcp(token, "tools/call", { name: TOOL_NAME, arguments: {} });
      assert.notEqual(result.isError, true, JSON.stringify(result));
      assert.deepEqual(result.structuredContent, {
        ok: true,
        status: 200,
        revalidatedAt: "2026-12-01T10:00:00.000Z",
      });
      assert.equal(stub.requests.length, 1);

      stub.status(401);
      const failed = (await mcp(token, "tools/call", { name: TOOL_NAME, arguments: {} })).result;
      assert.equal(failed.isError, true);
      assert.equal(failed.structuredContent.error, ERRORS.unauthorized);
    });

    test("is hidden from and refused to tokens without product updates", async () => {
      for (const token of [
        await tokenFor(["plugin::content-manager.explorer.read"], PRODUCT_UID),
        await tokenFor(["plugin::content-manager.explorer.update"], ORDER_UID),
      ]) {
        assert.ok(!(await toolNames(token)).includes(TOOL_NAME));
        const reply = await mcp(token, "tools/call", { name: TOOL_NAME, arguments: {} });
        assert.ok(reply.error || reply.result?.isError, JSON.stringify(reply));
      }
      assert.equal(stub.requests.length, 0);
    });
  });

  describe("catalog publication state", () => {
    const tokenOfType = async (type, permissions) =>
      (
        await strapi.service("admin::api-token-content-api").create({
          name: `state ${randomUUID()}`,
          description: "",
          type,
          lifespan: null,
          ...(permissions && { permissions }),
        })
      ).accessKey;

    const getState = (authorization) =>
      fetch(`${app.url}/api/storefront/catalog-state`, {
        headers: authorization ? { authorization } : {},
      });

    const publish = (body, authorization = `Bearer ${SECRET}`) =>
      fetch(`${app.url}/api/storefront/catalog-publications`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(authorization && { authorization }) },
        body: JSON.stringify(body),
      });

    test("only API tokens that can read products see the state", async () => {
      assert.ok([401, 403].includes((await getState()).status));
      const user = await strapi.db.query("plugin::users-permissions.user").create({
        data: { username: `u-${randomUUID()}`, email: `${randomUUID()}@example.com`, confirmed: true },
      });
      const jwt = strapi.plugin("users-permissions").service("jwt").issue({ id: user.id });
      assert.ok([401, 403].includes((await getState(`Bearer ${jwt}`)).status));
      const unrelated = await tokenOfType("custom", ["api::brand.brand.find"]);
      assert.equal((await getState(`Bearer ${unrelated}`)).status, 403);

      for (const token of [
        await tokenOfType("read-only"),
        await tokenOfType("custom", ["api::product.product.find"]),
      ]) {
        const response = await getState(`Bearer ${token}`);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const state = await response.json();
        assert.deepEqual(state, await readCatalogState(strapi));
        assert.equal(typeof state.epoch, "string");
        assert.equal(typeof state.scopes, "object");
        assert.equal(typeof state.visibility, "object");
        assert.match(state.publishedAt, /Z$/);
      }
    });

    test("the storefront publishes with the shared refresh secret only", async () => {
      for (const authorization of [null, "Bearer wrong", SECRET, `Basic ${SECRET}`]) {
        const response = await publish({ all: true }, authorization);
        assert.equal(response.status, 401, String(authorization));
      }
      const before = await readCatalogState(strapi);
      const response = await publish({ products: [{ odId: 70, compositeId: "135-moved" }] });
      assert.equal(response.status, 200);
      const { scope, state } = await response.json();
      assert.deepEqual(scope, { products: [{ odId: 70, compositeId: "135-moved" }] });
      assert.equal(state.revision, before.revision + 1);
      assert.deepEqual(state.all, before.all);
      const entry = [state.revision, Date.parse(state.publishedAt)];
      assert.deepEqual(state.lists, entry);
      for (const key of ["n:70", "n:135", "c:135-moved"]) {
        assert.deepEqual(state.scopes[key], entry, key);
      }
      assert.equal(stub.requests.length, 0);

      const many = Array.from({ length: 201 }, (_, index) => ({ odId: index + 1 }));
      const full = await (await publish({ products: many })).json();
      assert.deepEqual(full.scope, { all: true });
      const empty = await (await publish({})).json();
      assert.deepEqual(empty.scope, { all: true });
      const emptyMs = Date.parse(empty.state.publishedAt);
      assert.deepEqual(empty.state.all, [empty.state.revision, emptyMs]);
    });

    const orderPublication = (body, authorization = `Bearer ${SECRET}`) =>
      fetch(`${app.url}/api/storefront/order-publications`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(authorization && { authorization }) },
        body: JSON.stringify(body),
      });

    test("order publications need the shared refresh secret and an order number", async () => {
      const before = await readCatalogState(strapi);
      for (const authorization of [null, "Bearer wrong", SECRET]) {
        const response = await orderPublication({ order: 1 }, authorization);
        assert.equal(response.status, 401, String(authorization));
        assert.equal(response.headers.get("cache-control"), "no-store");
      }
      for (const body of [{}, { order: "1" }, { order: 0 }, { order: -4 }, { order: 1.5 }, { order: 2 ** 31 }]) {
        const response = await orderPublication(body);
        assert.equal(response.status, 400, JSON.stringify(body));
      }
      const unknown = await orderPublication({ order: 999_999 });
      assert.equal(unknown.status, 200);
      assert.deepEqual(await unknown.json(), { epoch: before.epoch, revision: before.revision });
      assert.equal((await readCatalogState(strapi)).revision, before.revision, "nothing is published");
      assert.equal(stub.requests.length, 0);
    });

    test(
      "the storefront that took an order gets the revision that covers its stock move",
      { skip: dialect !== "postgres" && "row locks need PostgreSQL" },
      async () => {
        const { Client } = require("pg");
        const coal = await f.catalog.coal();
        await settled();
        stub.reset();
        const before = await readCatalogState(strapi);
        const holder = new Client({ connectionString: process.env.DATABASE_URL });
        await holder.connect();
        const { restore } = captureWarnings();
        let order;
        let answer;
        try {
          await holder.query("begin");
          await holder.query("select * from storefront_catalog_state where id = 1 for update");
          order = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
          const [intent] = await strapi.db.connection(DELIVERY_TABLE).select();
          assert.equal(intent.revision, null);
          assert.equal((await readCatalogState(strapi)).revision, before.revision, "the move waits as an intent");
          const asked = orderPublication({ order: order.id });
          await sleep(300);
          await holder.query("commit");
          answer = await asked;
        } finally {
          await holder.end();
          restore();
        }
        assert.equal(answer.status, 200);
        assert.equal(answer.headers.get("cache-control"), "no-store");
        const covering = await answer.json();
        const state = await readCatalogState(strapi);
        assert.equal(state.revision, before.revision + 1, "the stock move has exactly one publication");
        assert.deepEqual(covering, { epoch: state.epoch, revision: state.revision, ...stockMove("coal", coal) });
        const locked = new Client({ connectionString: process.env.DATABASE_URL });
        await locked.connect();
        const quiet = captureWarnings();
        try {
          await locked.query("begin");
          await locked.query(`lock table ${strapi.db.metadata.get("api::type.type").tableName} in access exclusive mode`);
          const startedAt = Date.now();
          const unlisted = await orderPublication({ order: order.id });
          assert.deepEqual(await unlisted.json(), { epoch: state.epoch, revision: state.revision });
          assert.ok(Date.now() - startedAt < 1500, "listings that cannot be read do not hold the answer");
          assert.match(quiet.warnings.at(-1), /listings of order \d+ could not be read: .*timeout/);
        } finally {
          await locked.query("rollback");
          await locked.end();
          quiet.restore();
        }
        const again = await orderPublication({ order: order.id });
        assert.deepEqual(await again.json(), covering, "asking again publishes nothing more");
        await settled();
        assert.equal((await readCatalogState(strapi)).revision, before.revision + 1);
        assert.deepEqual(
          stub.requests.map(({ body }) => body),
          [{ revision: state.revision, epoch: state.epoch, ...stockMove("coal", coal) }],
          "the configured storefront gets the same revision"
        );
        assert.equal(await loadPending(strapi), null);
      }
    );

    test("an order that holds a product withdrawn since gets the revision without listings", async () => {
      const coal = await f.catalog.coal();
      const withdrawn = await f.catalog.ukOnly();
      const order = await f.createOrder([
        { compositeId: coal.compositeId, quantity: 1 },
        { compositeId: withdrawn.compositeId, quantity: 1 },
      ]);
      await settled();
      const listed = await (await orderPublication({ order: order.id })).json();
      assert.deepEqual(listed.lists, ["coal"]);
      assert.deepEqual(listed.products.map(({ compositeId }) => compositeId).sort(), [coal.compositeId, withdrawn.compositeId].sort());
      await strapi.documents(PRODUCT_UID).unpublish({ documentId: withdrawn.documentId, locale: "*" });
      await settled();
      const answer = await orderPublication({ order: order.id });
      const state = await readCatalogState(strapi);
      assert.deepEqual(await answer.json(), { epoch: state.epoch, revision: state.revision });
    });

    test("concurrent publications get distinct consecutive revisions", async () => {
      const { publishCatalog } = require("../src/storefront/catalog-state.js");
      const before = await readCatalogState(strapi);
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, index) => publishCatalog(strapi, { products: [{ odId: index + 1 }] }))
      );
      const revisions = results.map(({ state }) => state.revision).sort((a, b) => a - b);
      assert.deepEqual(
        revisions,
        Array.from({ length: 12 }, (_, index) => before.revision + index + 1)
      );
      const times = results
        .map(({ state }) => state)
        .sort((a, b) => a.revision - b.revision)
        .map(({ publishedAt }) => Date.parse(publishedAt));
      for (let index = 1; index < times.length; index++) assert.ok(times[index] > times[index - 1]);
      const after = await readCatalogState(strapi);
      assert.equal(after.revision, before.revision + 12);
      assert.deepEqual(after.lists, [after.revision, Date.parse(after.publishedAt)]);
    });
  });
});
