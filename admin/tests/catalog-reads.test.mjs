import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const catalogMiddleware = require("../src/middlewares/catalog-reads.js");
const { trackCatalogFields } = require("../src/storefront/catalog-execution.js");
const { createReadQueue } = require("../src/storefront/read-queue.js");
const { Client } = require("pg");

test("finishing a GraphQL response waits for every resolver that already started", async () => {
  const response = { destroyed: false };
  const fields = trackCatalogFields(response);
  const first = fields.start();
  const second = fields.start();
  response.destroyed = true;
  assert.throws(() => fields.start(), /read has ended/);
  response.destroyed = false;
  let finished = false;
  const complete = fields.finish().then(() => {
    finished = true;
  });
  assert.throws(() => fields.start(), /read has ended/);
  first();
  await Promise.resolve();
  assert.equal(finished, false);
  second();
  await complete;
  assert.equal(finished, true);
});

test("a full queue rejects immediately and skips disconnected and expired waiters", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const queue = createReadQueue({ maxActive: 1, maxWaiting: 2, waitMs: 100 });
  assert.equal(await queue.acquire(new EventEmitter()), true);
  const disconnected = new EventEmitter();
  const canceled = queue.acquire(disconnected);
  const expired = queue.acquire(new EventEmitter());
  assert.equal(await queue.acquire(new EventEmitter()), false);
  disconnected.emit("close");
  assert.equal(await canceled, false);
  t.mock.timers.tick(100);
  assert.equal(await expired, false);
  const first = queue.acquire(new EventEmitter());
  const second = queue.acquire(new EventEmitter());
  queue.release();
  assert.equal(await first, true);
  queue.release();
  assert.equal(await second, true);
  queue.release();
});

test("a single database connection stays available for native requests", async () => {
  const middleware = catalogMiddleware({}, { strapi: { config: { get: () => 1 } } });
  const ctx = {
    path: "/graphql",
    method: "POST",
    query: { storefront: "catalog" },
    res: new EventEmitter(),
    set() {},
  };
  await middleware(ctx, () => assert.fail("No catalog connection is available"));
  assert.equal(ctx.status, 503);
  ctx.query = {};
  assert.equal(await middleware(ctx, () => "native"), "native");
});

const fakeStrapi = (poolMax = 10) => ({
  config: { get: () => poolMax },
  db: { dialect: { client: "sqlite" }, transaction: (run) => run({ trx: {} }) },
  auth: { authenticate: async () => true },
});

const catalogRequest = (middleware, next, path = "/graphql") => {
  const res = new EventEmitter();
  res.destroyed = false;
  const ctx = {
    path,
    method: "POST",
    query: path === "/graphql" ? { storefront: "catalog" } : {},
    res,
    state: {},
    headers: {},
    set(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
  };
  return { res, ctx, done: Promise.resolve(middleware(ctx, next)).then(() => ctx) };
};

const withEnv = (t, values) => {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
};

test("catalog reads wait up to eight seconds, forty-eight in line behind three, and health checks never queue", { timeout: 5000 }, async (t) => {
  withEnv(t, {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const middleware = catalogMiddleware({}, { strapi: fakeStrapi() });
  const gate = Promise.withResolvers();
  let running = 0;
  const next = async () => {
    running++;
    await gate.promise;
  };
  const active = Array.from({ length: 3 }, () => catalogRequest(middleware, next));
  const queued = Array.from({ length: 48 }, () => catalogRequest(middleware, next));
  const refused = await catalogRequest(middleware, next).done;
  assert.equal(refused.status, 503);
  assert.equal(refused.headers["retry-after"], "1");
  await new Promise(setImmediate);
  assert.equal(running, 3);

  const health = catalogRequest(middleware, async () => "healthy", "/_health");
  assert.equal(await health.done.then(() => "passed"), "passed");
  assert.equal(health.ctx.status, undefined);

  const leaving = queued.pop();
  leaving.res.destroyed = true;
  leaving.res.emit("close");
  assert.equal((await leaving.done).status, 503);

  t.mock.timers.tick(7999);
  await new Promise(setImmediate);
  assert.equal(queued.filter(({ ctx }) => ctx.status === 503).length, 0);
  t.mock.timers.tick(1);
  const expired = await Promise.all(queued.map(({ done }) => done));
  assert.ok(expired.every(({ status }) => status === 503));
  assert.equal(running, 3);
  gate.resolve();
  await Promise.all(active.map(({ done }) => done));
});

test("the catalog queue's wait and length come from the environment", { timeout: 5000 }, async (t) => {
  withEnv(t, { STOREFRONT_CATALOG_QUEUE_WAIT_MS: "50", STOREFRONT_CATALOG_QUEUE_MAX_WAITING: "1" });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const middleware = catalogMiddleware({}, { strapi: fakeStrapi() });
  const gate = Promise.withResolvers();
  const next = () => gate.promise;
  const active = Array.from({ length: 3 }, () => catalogRequest(middleware, next));
  const waiting = catalogRequest(middleware, next);
  assert.equal((await catalogRequest(middleware, next).done).status, 503);
  t.mock.timers.tick(50);
  assert.equal((await waiting.done).status, 503);
  gate.resolve();
  await Promise.all(active.map(({ done }) => done));
});

test("a catalog queue wait from the environment is capped at a minute", { timeout: 5000 }, async (t) => {
  withEnv(t, { STOREFRONT_CATALOG_QUEUE_WAIT_MS: "9999999999", STOREFRONT_CATALOG_QUEUE_MAX_WAITING: "1" });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const middleware = catalogMiddleware({}, { strapi: fakeStrapi() });
  const gate = Promise.withResolvers();
  const next = () => gate.promise;
  const active = Array.from({ length: 3 }, () => catalogRequest(middleware, next));
  const waiting = catalogRequest(middleware, next);
  t.mock.timers.tick(59_999);
  await new Promise(setImmediate);
  assert.equal(waiting.ctx.status, undefined);
  t.mock.timers.tick(1);
  assert.equal((await waiting.done).status, 503);
  gate.resolve();
  await Promise.all(active.map(({ done }) => done));
});

const catalogPath = "/graphql?storefront=catalog";
const brandQuery = `
  query Brand($slug: String!) {
    brands: brands_connection(filters: { slug: { eq: $slug } }) {
      data { attributes { name } }
      meta { pagination { total } }
    }
  }
`;
const createOrder = `mutation ($data: OrderInput!) {
  createOrder(data: $data) { data { id attributes { order } } }
}`;

describe("catalog reads at the shared Strapi source", { skip: SKIP_REASON }, () => {
  let app;
  let product;
  let fixtures;
  let token;
  let locker;

  const request = async (path, query, variables, { signal, authorization = token } = {}) => {
    const response = await fetch(app.url + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authorization && { authorization: `Bearer ${authorization}` }),
      },
      body: JSON.stringify({ query, variables }),
      signal,
    });
    return { status: response.status, body: await response.json() };
  };
  const catalogRead = (slug, options) => request(catalogPath, brandQuery, { slug }, options);

  before(async () => {
    app = await startStrapi({
      name: "catalog_reads",
      listen: true,
      env: { DATABASE_POOL_MAX: "5", STOREFRONT_REVALIDATE_URL: "", STOREFRONT_CATALOG_QUEUE_WAIT_MS: "1000" },
    });
    fixtures = createOrderFixtures(app.strapi);
    product = await fixtures.createProduct({ name: "Fixture coal", price: 237, stock: 3 });
    await fixtures.createPromocode({ name: "SPRING" });
    await app.strapi.documents("api::brand.brand").create({
      data: { name: "Available brand", slug: "available" },
      status: "published",
    });
    token = (
      await app.strapi.service("admin::api-token-content-api").create({
        name: "Fixture shop",
        type: "custom",
        lifespan: null,
        permissions: [
          "api::brand.brand.find",
          "api::promocode.promocode.find",
          "api::order.order.create",
          "api::product.product.find",
        ],
      })
    ).accessKey;
    locker = new Client({ connectionString: process.env.DATABASE_URL });
    await locker.connect();
  });

  after(async () => {
    await locker?.end();
    await app?.stop();
  });

  test("a read renews an API token before the read-only authentication pass reaches its hourly write", async () => {
    const tokens = app.strapi.db.query("admin::api-token");
    const where = { name: "Fixture shop" };
    const lastUsedAt = new Date(Date.now() - 59 * 60_000);
    await tokens.update({ where, data: { lastUsedAt } });
    const response = await catalogRead("available");
    assert.equal(response.status, 200);
    assert.equal(response.body.errors, undefined);
    const token = await tokens.findOne({ where });
    assert.ok(Date.now() - Date.parse(token.lastUsedAt) < 60_000);
  });

  test("the catalog resolver uses a read-only PostgreSQL transaction with a statement deadline", async () => {
    const settings = [];
    const unsubscribe = app.strapi.db.lifecycles.subscribe({
      models: ["api::brand.brand"],
      async beforeFindMany() {
        assert.equal(app.strapi.db.inTransaction(), true);
        await app.strapi.db.transaction(async ({ trx }) => {
          const { rows } = await trx.raw(
            "select current_setting('transaction_read_only') as mode, current_setting('transaction_isolation') as isolation, current_setting('statement_timeout') as timeout"
          );
          settings.push(rows[0]);
        });
      },
    });
    try {
      const result = await catalogRead("available");
      assert.equal(result.body.errors, undefined, JSON.stringify(result.body.errors));
      assert.ok(settings.length > 0);
      for (const row of settings) assert.deepEqual(row, { mode: "on", isolation: "repeatable read", timeout: "15s" });
    } finally {
      unsubscribe();
    }
  });

  test("an order finishes while three catalog SQL sessions stay blocked, including a disconnected reader", async () => {
    const sql = new Map();
    const record = (query) => {
      const ctx = app.strapi.requestContext.get();
      if (!ctx?.state.catalogFields || ctx.query.storefront !== "catalog") return;
      const slug = ctx.request.body.variables.slug;
      if (!sql.has(slug)) sql.set(slug, new Set());
      sql.get(slug).add(query.__knexUid);
    };
    app.strapi.db.connection.on("query", record);
    const blockers = async () => {
      const { rows } = await locker.query(`
        select count(*)::int as waiting from pg_stat_activity
        where datname = current_database() and pg_backend_pid() = any(pg_blocking_pids(pid))
      `);
      return rows[0].waiting;
    };
    const controller = new AbortController();
    const pending = [];
    try {
      await locker.query("BEGIN");
      await locker.query("LOCK TABLE brands IN ACCESS EXCLUSIVE MODE");
      const active = catalogRead("disconnect", { signal: controller.signal });
      pending.push(active, catalogRead("available"), catalogRead("missing"));
      const deadline = Date.now() + 4000;
      while ((await blockers()) !== 3 && Date.now() < deadline) await delay(10);
      assert.equal(await blockers(), 3);
      const promo = await request("/graphql?storefront=checkout", `query Discount {
        promocodes: promocodes_connection(filters: { name: { eq: "SPRING" } }) {
          data { attributes { name } }
        }
      }`, {});
      assert.equal(promo.status, 200);
      assert.deepEqual(promo.body.data?.promocodes.data.map(row => row.attributes.name), ["SPRING"]);
      const failed = assert.rejects(active, { name: "AbortError" });
      controller.abort();
      await failed;

      const server = app.strapi.server.httpServer;
      const cancel = new AbortController();
      const received = once(server, "request");
      const queued = catalogRead("canceled", { signal: cancel.signal });
      const [, response] = await received;
      const closed = once(response, "close");
      const abandoned = assert.rejects(queued, { name: "AbortError" });
      cancel.abort();
      await Promise.all([abandoned, closed]);

      const waiting = catalogRead("expired");
      const order = await request("/graphql", createOrder, {
        data: {
          name: "Fixture customer",
          order: [{ compositeId: product.compositeId, quantity: 2 }],
        },
      });
      assert.equal(order.status, 200);
      assert.equal(order.body.errors, undefined, JSON.stringify(order.body.errors));
      const created = order.body.data.createOrder.data;
      assert.equal(await fixtures.isReserved(created), true);
      assert.equal(created.attributes.order[0].price, 237);
      assert.equal(created.attributes.order[0].quantity, 2);
      assert.deepEqual(await fixtures.stock(product), [1, 1]);

      const timedOut = await waiting;
      assert.equal(timedOut.status, 503, JSON.stringify(timedOut.body));
      assert.ok(timedOut.body.errors.length);
      assert.equal(await blockers(), 3);
      assert.deepEqual([...sql.keys()].sort(), ["available", "disconnect", "missing"]);
      const arrived = once(server, "request");
      pending.push(catalogRead("resumed"));
      await arrived;
    } finally {
      await locker.query("ROLLBACK");
      await Promise.allSettled(pending);
      app.strapi.db.connection.off("query", record);
    }
    const [, found, missing, resumed] = await Promise.allSettled(pending);
    assert.equal(found.value.body.data.brands.meta.pagination.total, 1);
    assert.equal(missing.value.body.data.brands.meta.pagination.total, 0);
    assert.equal(resumed.value.status, 200);
    assert.deepEqual([...sql.keys()].sort(), ["available", "disconnect", "missing", "resumed"]);
    assert.ok(
      [...sql.values()].every(
        (connections) => connections.size === 1 && !connections.has(undefined)
      )
    );
    assert.equal(
      (await catalogRead("available")).body.data.brands.data[0].attributes.name,
      "Available brand"
    );
    assert.equal(await blockers(), 0);
  });

  test("the catalog accepts only queries and enforces the native field permissions", async () => {
    const denied = await catalogRead("available", { authorization: null });
    assert.ok(denied.status === 401 || denied.body.errors?.length);
    assert.equal(denied.body.data?.brands?.data, undefined);
    const mutation = await request(catalogPath, createOrder, {
      data: {
        name: "Fixture customer",
        order: [{ compositeId: product.compositeId, quantity: 1 }],
      },
    });
    assert.equal(mutation.status, 400, JSON.stringify(mutation.body));
    assert.match(mutation.body.errors[0].message, /Only queries/);
    const checkoutMutation = await request("/graphql?storefront=checkout", createOrder, { data: {} });
    assert.equal(checkoutMutation.status, 400, JSON.stringify(checkoutMutation.body));
    assert.match(checkoutMutation.body.errors[0].message, /Only queries/);
  });
});
