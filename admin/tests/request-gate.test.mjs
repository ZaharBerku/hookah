import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { after, before, describe, test } from "node:test";
import { inspect } from "node:util";

import { SKIP_REASON, adminClient, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { classify, createCredentialRegistry, createRefusalCounter, getRegistry } = require("../src/net/request-gate.js");
const requestGate = require("../src/middlewares/request-gate.js");
const catalogFlights = require("../src/middlewares/catalog-flights.js");
const catalogReads = require("../src/middlewares/catalog-reads.js");
const middlewaresConfig = require("../config/middlewares.js");

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const KIB = 1024;

describe("the registry of accepted credentials", () => {
  test("a credential is known only between its acceptance and its rejection", () => {
    const registry = createCredentialRegistry();
    assert.equal(registry.isKnown("shop-token"), false);
    registry.accept("shop-token");
    assert.equal(registry.isKnown("shop-token"), true);
    assert.equal(registry.isKnown("shop-token2"), false);
    assert.equal(registry.size(), 1);
    registry.reject("shop-token");
    assert.equal(registry.isKnown("shop-token"), false);
    assert.equal(registry.size(), 0);
  });

  test("the registry shows no raw credential and an empty one is never known", () => {
    const registry = createCredentialRegistry({ seed: ["seeded-secret", ""] });
    registry.accept("shop-token");
    registry.accept("");
    assert.equal(registry.isKnown(""), false);
    assert.equal(registry.isKnown(null), false);
    assert.doesNotMatch(inspect(registry, { depth: null, showHidden: true }), /shop-token|seeded-secret/);
  });

  test("a credential stays known for a day after its last acceptance", () => {
    let now = 1_000_000;
    const registry = createCredentialRegistry({ now: () => now });
    registry.accept("shop-token");
    now += 23 * HOUR;
    assert.equal(registry.isKnown("shop-token"), true);
    now += 2 * HOUR;
    assert.equal(registry.isKnown("shop-token"), false);

    registry.accept("shop-token");
    now += 23 * HOUR;
    registry.accept("shop-token");
    now += 23 * HOUR;
    assert.equal(registry.isKnown("shop-token"), true);
  });

  test("the sixty-fifth credential replaces the least recently accepted one, never a seeded secret", () => {
    const registry = createCredentialRegistry({ seed: ["seeded-secret"] });
    for (let index = 0; index < 64; index++) registry.accept(`token-${index}`);
    registry.accept("token-0");
    registry.accept("token-64");
    assert.equal(registry.size(), 64);
    assert.equal(registry.isKnown("token-0"), true);
    assert.equal(registry.isKnown("token-1"), false);
    assert.equal(registry.isKnown("token-2"), true);
    assert.equal(registry.isKnown("token-64"), true);
    assert.equal(registry.isKnown("seeded-secret"), true);
    registry.reject("seeded-secret");
    assert.equal(registry.isKnown("seeded-secret"), true);
  });

  test("one application shares one registry, seeded with its refresh secret", () => {
    const strapi = { config: { get: (key) => (key === "storefront.revalidateSecret" ? " refresh-secret " : undefined) } };
    const registry = getRegistry(strapi);
    assert.equal(getRegistry(strapi), registry);
    assert.equal(registry.isKnown("refresh-secret"), true);
    assert.equal(registry.size(), 0);
    const other = getRegistry({ config: { get: () => "" } });
    assert.notEqual(other, registry);
    assert.equal(other.isKnown("refresh-secret"), false);
  });
});

describe("what the gate reads from a request", () => {
  const read = (path, { method = "GET", query = {}, headers = {} } = {}) => classify({ method, path, query, headers });
  const bearerOf = (authorization) => read("/graphql", { headers: { authorization } }).bearer;

  test("only GraphQL and the content API are gated, however the router would match them", () => {
    for (const path of ["/graphql", "/GraphQL", "/graphql/", "/api/products", "/API/products", "/api/"]) {
      assert.equal(read(path).gated, true, path);
    }
    for (const path of ["/admin/login", "/mcp", "/_health", "/apiary", "/graphql-docs", "/", "/uploads/a.png"]) {
      const { gated, lane } = read(path);
      assert.deepEqual({ gated, lane }, { gated: false, lane: null }, path);
    }
  });

  test("a request target without a path is not gated", () => {
    for (const path of [null, undefined]) {
      const { gated, graphql, lane, webhook } = read(path, { method: "POST" });
      assert.deepEqual({ gated, graphql, lane, webhook }, { gated: false, graphql: false, lane: null, webhook: false });
    }
  });

  test("storefront reads keep their own lanes and everything else is plain", () => {
    const post = (path, query) => read(path, { method: "POST", query }).lane;
    assert.equal(post("/graphql", {}), "plain");
    assert.equal(post("/graphql", { storefront: "other" }), "plain");
    assert.equal(post("/graphql", { storefront: "catalog" }), "catalog");
    assert.equal(post("/graphql", { storefront: "checkout" }), "checkout");
    assert.equal(post("/graphql/", { storefront: "catalog" }), "plain");
    assert.equal(read("/api/storefront/catalog-state").lane, "state");
    assert.equal(read("/api/storefront/catalog-state", { method: "HEAD" }).lane, "plain");
    assert.equal(read("/API/storefront/catalog-state").lane, "plain");
    assert.equal(read("/api/upload", { method: "POST" }).lane, "plain");
  });

  test("a webhook is recognised by its method, path and header", () => {
    const webhook = (path, headers, method = "POST") => read(path, { method, headers }).webhook;
    const carrier = { "x-np-key": "key" };
    const telegram = { "x-telegram-bot-api-secret-token": "key" };
    assert.equal(webhook("/api/order-tracking/webhook", carrier), true);
    assert.equal(webhook("/api/order-tracking/webhook", {}), false);
    assert.equal(webhook("/api/order-tracking/webhook", { "x-np-key": "" }), false);
    assert.equal(webhook("/api/order-tracking/webhook", telegram), false);
    assert.equal(webhook("/api/order-tracking/webhook", carrier, "GET"), false);
    assert.equal(webhook("/api/order-telegram/webhook", telegram), true);
    assert.equal(webhook("/api/order-telegram/webhook", {}), false);
    assert.equal(webhook("/api/products", { ...carrier, ...telegram }), false);
  });

  test("a bearer is read the way Strapi reads it", () => {
    assert.equal(bearerOf("Bearer token"), "token");
    assert.equal(bearerOf("bearer token"), "token");
    assert.equal(bearerOf("Bearer  token"), "token");
    for (const value of [undefined, "", "Bearer", "Bearer ", "Bearer a b", "Basic token", "token"]) {
      assert.equal(bearerOf(value), null, String(value));
    }
  });

  test("the declared size is compared with 256 KiB, or 15 MiB for an upload", () => {
    const over = (path, length) => {
      const { declaredLength, sizeLimit } = read(path, { method: "POST", headers: { "content-length": length } });
      return declaredLength > sizeLimit;
    };
    assert.equal(over("/graphql", "262144"), false);
    assert.equal(over("/graphql", "262145"), true);
    assert.equal(over("/api/products", "9".repeat(400)), true);
    assert.equal(over("/api/upload", String(15 * KIB * KIB)), false);
    assert.equal(over("/api/upload", String(15 * KIB * KIB + 1)), true);
    assert.equal(over("/api/upload/files", "262145"), true);
    for (const length of [undefined, "", "abc", "-1", "1.5", "0x10"]) {
      assert.equal(read("/graphql", { headers: { "content-length": length } }).declaredLength, null, String(length));
    }
    assert.equal(read("/graphql", { headers: { "content-length": "0" } }).declaredLength, 0);
  });
});

test("refusals are summed by reason and path without what a caller put in the path", () => {
  const refusals = createRefusalCounter();
  assert.equal(refusals.take(), null);
  refusals.add("no credentials", "/api/products/12");
  refusals.add("no credentials", "/API/products");
  refusals.add("queue full", "/graphql/");
  refusals.add("no credentials", `/api/${"f".repeat(256)}`);
  refusals.add("no credentials", "/api/%0Aforged");
  assert.equal(
    refusals.take(),
    "5 requests: no credentials /api/products 2, queue full /graphql 1, no credentials /api/* 2"
  );
  assert.equal(refusals.take(), null);
  for (let index = 0; index < 500; index++) refusals.add("no credentials", `/api/path-${index}`);
  assert.ok(refusals.take().length < 2000);
});

const flush = async () => {
  for (let turn = 0; turn < 3; turn++) await new Promise(setImmediate);
};

const withEnv = (t, values) => {
  const keys = ["REQUEST_GATE_MODE", "REQUEST_GATE_MAX_ACTIVE", "REQUEST_GATE_MAX_WAITING", "REQUEST_GATE_WAIT_MS"];
  const previous = keys.map((key) => process.env[key]);
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, values);
  t.after(() =>
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    })
  );
};

const createGate = (t, { env = {}, valid = [], users = [], publicRole = false, secret = "refresh-secret", authenticate, lanes = false } = {}) => {
  withEnv(t, env);
  const accepted = new Set(valid);
  const strategyOf = (token) => {
    if (accepted.has(token)) return "content-api-token";
    return users.includes(token) || (publicRole && !token) ? "users-permissions" : undefined;
  };
  const checks = [];
  const running = { now: 0, peak: 0 };
  const logs = [];
  const infos = [];
  const log = (message) => logs.push(message);
  const strapi = {
    config: { get: (key, fallback) => (key === "storefront.revalidateSecret" ? secret : fallback) },
    log: { warn: log, error: log, info: (message) => infos.push(message) },
    db: { dialect: { client: "sqlite" }, transaction: (run) => run({ trx: {} }) },
    auth: {
      async authenticate(ctx, next) {
        assert.equal(ctx.state.route.info.type, "content-api");
        const token = ctx.request.header.authorization?.split(" ")[1];
        checks.push(token);
        running.peak = Math.max(running.peak, ++running.now);
        try {
          await authenticate?.(token);
        } finally {
          running.now--;
        }
        const name = strategyOf(token);
        if (!name) return ctx.unauthorized("Missing or invalid credentials");
        ctx.state.auth = { credentials: token ? { id: 1 } : null, strategy: { name } };
        return next();
      },
    },
  };
  const chain = [requestGate, ...(lanes ? [catalogFlights, catalogReads] : [])].map((create) => create({}, { strapi }));
  const middleware = (ctx, next) => chain.reduceRight((rest, step) => () => step(ctx, rest), next)();

  // Like a Strapi route, `run` answers after the token was checked again unless it says otherwise.
  const send = (path, { token, method = "POST", headers = {}, query = {}, run } = {}) => {
    const res = new EventEmitter();
    res.destroyed = false;
    const requestHeaders = { ...headers, ...(token && { authorization: `Bearer ${token}` }) };
    const ctx = {
      path,
      method,
      query,
      headers: requestHeaders,
      request: { header: requestHeaders },
      res,
      state: {},
      status: 404,
      sent: {},
      get: (name) => requestHeaders[name] ?? "",
      set(name, value) {
        this.sent[name.toLowerCase()] = value;
      },
      unauthorized(message) {
        this.status = 401;
        this.body = { error: message };
      },
    };
    const request = { ctx, res, passed: 0 };
    request.done = Promise.resolve(
      middleware(ctx, async () => {
        request.passed++;
        const name = strategyOf(token);
        if (name) ctx.state.auth = { credentials: { id: 1 }, strategy: { name } };
        ctx.status = 200;
        await run?.(ctx);
      })
    ).then(() => ctx);
    return request;
  };
  const leave = (request) => {
    request.res.destroyed = true;
    request.res.emit("close");
  };
  return { strapi, middleware, registry: getRegistry(strapi), accepted, checks, running, logs, infos, send, leave };
};

const INVALID = "Missing or invalid credentials";
const NOT_STARTED = "x-request-not-started";
const answer = (status) => (ctx) => {
  ctx.status = status;
};

/** Limits under which one held request leaves no room for another known caller. */
const ONE_PLACE = { REQUEST_GATE_MAX_ACTIVE: "1", REQUEST_GATE_MAX_WAITING: "0" };

const assertRefused = (ctx, status, error) => {
  assert.equal(ctx.status, status);
  if (ctx.path === "/graphql") {
    const [{ message, extensions }, ...others] = ctx.body.errors;
    assert.ok(message);
    assert.deepEqual(extensions, { code: error === INVALID ? "UNAUTHORIZED" : error });
    assert.deepEqual([Object.keys(ctx.body), others], [["errors"], []]);
  } else assert.deepEqual(ctx.body, { error });
  assert.equal(ctx.sent["cache-control"], "no-store");
  assert.equal(ctx.sent["retry-after"], status === 503 ? "1" : undefined);
  assert.equal(ctx.sent[NOT_STARTED], status === 503 ? "1" : undefined);
};

describe("the gate in front of the CMS", { timeout: 10_000 }, () => {
  test("it stands after the error handler and right before the security headers", () => {
    const names = middlewaresConfig.map((entry) => entry.name ?? entry);
    assert.ok(names.indexOf("global::request-gate") > names.indexOf("strapi::errors"));
    assert.equal(names.indexOf("global::request-gate"), names.indexOf("strapi::security") - 1);
  });

  test("a request without credentials is refused before anything else runs", async (t) => {
    const gate = createGate(t);
    for (const headers of [{}, { authorization: "Bearer" }, { authorization: "Basic abc" }]) {
      const request = gate.send("/api/products", { headers });
      assertRefused(await request.done, 401, "UNAUTHORIZED");
      assert.equal(request.passed, 0);
    }
    assert.deepEqual(gate.checks, []);
  });

  test("a body declared over the limit is refused, whoever sends it", async (t) => {
    const gate = createGate(t, { valid: ["shop"] });
    gate.registry.accept("shop");
    const headers = { "content-length": "262145" };
    for (const token of ["shop", undefined]) {
      const request = gate.send("/graphql", { token, headers });
      Object.defineProperty(request.ctx, "req", { get: () => assert.fail("The body was touched") });
      assertRefused(await request.done, 413, "PAYLOAD_TOO_LARGE");
      assert.equal(request.passed, 0);
    }
    assert.equal((await gate.send("/api/upload", { token: "shop", headers }).done).status, 200);
    assert.equal((await gate.send("/graphql", { token: "shop", headers: { "content-length": "-1" } }).done).status, 200);
  });

  test("paths outside GraphQL and the content API pass untouched", async (t) => {
    const gate = createGate(t);
    for (const path of ["/_health", "/mcp", "/admin/login", "/upload"]) {
      const request = gate.send(path, { headers: { "content-length": "999999999" } });
      assert.equal((await request.done).status, 200);
      assert.equal(request.passed, 1);
    }
  });

  test("a token accepted once skips the queue of unknown tokens", async (t) => {
    const hold = Promise.withResolvers();
    const gate = createGate(t, { valid: ["shop"], authenticate: (token) => token !== "shop" && hold.promise });
    const first = gate.send("/api/products", { token: "shop" });
    assert.equal((await first.done).status, 200);
    assert.equal(first.passed, 1);
    assert.deepEqual(gate.checks, ["shop"]);

    const flood = Array.from({ length: 9 }, (_, index) => gate.send("/api/products", { token: `random-${index}` }));
    const again = gate.send("/api/products", { token: "shop" });
    assert.equal((await again.done).status, 200);
    assert.deepEqual(gate.checks, ["shop", "random-0"]);
    hold.resolve();
    for (const { done } of flood) assertRefused(await done, 401, INVALID);
    assert.ok(flood.every(({ passed }) => passed === 0));
  });

  test("unknown tokens are checked one at a time, eight wait and the tenth is refused", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const hold = Promise.withResolvers();
    const gate = createGate(t, { valid: ["shop"], authenticate: () => hold.promise });
    gate.registry.accept("shop");
    const flood = Array.from({ length: 9 }, (_, index) => gate.send("/graphql", { token: `random-${index}` }));
    assertRefused(await gate.send("/graphql", { token: "random-9" }).done, 503, "BUSY");
    assert.equal((await gate.send("/graphql", { token: "shop" }).done).status, 200);
    assert.equal((await gate.send("/api/storefront/reviews", { token: "refresh-secret" }).done).status, 200);
    assert.deepEqual(gate.checks, ["random-0"]);
    t.mock.timers.tick(1000);
    for (const { done } of flood.slice(1)) assertRefused(await done, 503, "BUSY");
    hold.resolve();
    assertRefused(await flood[0].done, 401, INVALID);
  });

  test("an unknown token leaves its queue once checked, however long its request takes", async (t) => {
    const hold = Promise.withResolvers();
    const gate = createGate(t, { valid: ["slow", "shop"] });
    const slow = gate.send("/graphql", { token: "slow", run: () => hold.promise });
    await flush();
    assert.equal(slow.passed, 1);
    assert.equal((await gate.send("/graphql", { token: "shop" }).done).status, 200);
    hold.resolve();
    await slow.done;
  });

  test("a storefront that comes back after a restart gets through a flood of random tokens", async (t) => {
    const gate = createGate(t, { valid: ["shop"], authenticate: () => new Promise(setImmediate) });
    let flooding = true;
    const flood = (async () => {
      for (let index = 0; flooding; index++) {
        gate.send("/graphql", { token: `random-${index}` });
        if (index % 3 === 0) await new Promise(setImmediate);
      }
    })();
    await flush();
    let attempts = 0;
    let answer;
    do {
      attempts++;
      answer = await gate.send("/graphql", { token: "shop" }).done;
      if (answer.status === 503) await new Promise(setImmediate);
    } while (answer.status === 503 && attempts < 200);
    assert.equal(answer.status, 200);
    const reads = await Promise.all(Array.from({ length: 20 }, () => gate.send("/graphql", { token: "shop" }).done));
    flooding = false;
    await flood;
    assert.ok(reads.every(({ status }) => status === 200));
  });

  test("six known requests run, the rest wait their turn and the queue has an end", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const gate = createGate(t, { valid: ["shop"] });
    gate.registry.accept("shop");
    const holds = [];
    const run = () => {
      const hold = Promise.withResolvers();
      holds.push(hold);
      return hold.promise;
    };
    const running = Array.from({ length: 6 }, () => gate.send("/graphql", { token: "shop", run }));
    const seventh = gate.send("/api/products", { token: "shop", run });
    await flush();
    assert.equal(holds.length, 6);
    assert.equal(seventh.passed, 0);
    holds[0].resolve();
    await running[0].done;
    await flush();
    assert.equal(seventh.passed, 1);

    const waiting = Array.from({ length: 48 }, () => gate.send("/graphql", { token: "shop", run }));
    assertRefused(await gate.send("/graphql", { token: "shop", run }).done, 503, "BUSY");
    t.mock.timers.tick(999);
    await flush();
    assert.ok(waiting.every(({ ctx }) => ctx.status === 404));
    t.mock.timers.tick(1);
    for (const { done } of waiting) assertRefused(await done, 503, "BUSY");
    for (const hold of holds) hold.resolve();
    await Promise.all([...running, seventh].map(({ done }) => done));
  });

  test("the limits of the known queue come from the environment", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const env = { REQUEST_GATE_MAX_ACTIVE: "1", REQUEST_GATE_MAX_WAITING: "1", REQUEST_GATE_WAIT_MS: "50" };
    const gate = createGate(t, { env, valid: ["shop"] });
    gate.registry.accept("shop");
    const hold = Promise.withResolvers();
    const active = gate.send("/graphql", { token: "shop", run: () => hold.promise });
    const waiting = gate.send("/graphql", { token: "shop" });
    assertRefused(await gate.send("/graphql", { token: "shop" }).done, 503, "BUSY");
    t.mock.timers.tick(50);
    assertRefused(await waiting.done, 503, "BUSY");
    hold.resolve();
    await active.done;
  });

  test("clients that leave, and requests that fail, give back exactly the slots they held", async (t) => {
    const gate = createGate(t, { valid: ["shop"] });
    gate.registry.accept("shop");
    const hold = Promise.withResolvers();
    const fail = async () => {
      await hold.promise;
      throw new Error("The handler failed");
    };
    const running = Array.from({ length: 6 }, () => gate.send("/graphql", { token: "shop", run: fail }));
    const waiting = Array.from({ length: 5 }, () => gate.send("/graphql", { token: "shop" }));
    await flush();
    gate.leave(waiting[0]);
    gate.leave(waiting[3]);
    gate.leave(running[0]);
    await flush();
    hold.resolve();
    assert.ok((await Promise.allSettled(running.map(({ done }) => done))).every(({ status }) => status === "rejected"));
    await Promise.all(waiting.map(({ done }) => done));
    assert.deepEqual(waiting.map(({ passed }) => passed), [0, 1, 1, 0, 1]);

    const next = Promise.withResolvers();
    const burst = Array.from({ length: 7 }, () => gate.send("/graphql", { token: "shop", run: () => next.promise }));
    await flush();
    assert.deepEqual(burst.map(({ passed }) => passed), [1, 1, 1, 1, 1, 1, 0]);
    next.resolve();
    await Promise.all(burst.map(({ done }) => done));
  });

  test("a client that leaves the queue of unknown tokens frees it for the next one", async (t) => {
    const hold = Promise.withResolvers();
    const gate = createGate(t, { valid: ["shop"], authenticate: (token) => token === "random" && hold.promise });
    const checked = gate.send("/graphql", { token: "random" });
    const left = gate.send("/graphql", { token: "gone" });
    gate.leave(left);
    gate.leave(checked);
    await left.done;
    const shop = gate.send("/graphql", { token: "shop" });
    hold.resolve();
    assert.equal((await shop.done).status, 200);
    assert.deepEqual(gate.checks, ["random", "shop"]);
  });

  test("a token Strapi stops accepting is unknown again, and its replacement becomes known", async (t) => {
    const gate = createGate(t, { valid: ["old"] });
    await gate.send("/graphql", { token: "old" }).done;
    assert.equal(gate.registry.isKnown("old"), true);
    gate.accepted.delete("old");
    gate.accepted.add("new");
    const run = (ctx) => {
      ctx.status = 401;
    };
    await gate.send("/graphql", { token: "old", run }).done;
    assert.equal(gate.registry.isKnown("old"), false);
    assertRefused(await gate.send("/graphql", { token: "old" }).done, 401, INVALID);
    await gate.send("/graphql", { token: "new" }).done;
    assert.equal(gate.registry.isKnown("new"), true);
    await gate.send("/api/orders", { token: "new", run: (ctx) => { ctx.status = 403; } }).done;
    assert.equal(gate.registry.isKnown("new"), true);
  });

  test("an answer proves a token only when Strapi authenticated it and did not fail", async (t) => {
    let now = 0;
    t.mock.method(Date, "now", () => now);
    const gate = createGate(t, { valid: ["shop"] });
    gate.registry.accept("shop");
    now = 23 * HOUR;
    await gate.send("/api/nowhere", { token: "shop", run: (ctx) => { ctx.status = 404; ctx.state.auth = undefined; } }).done;
    await gate.send("/graphql", { token: "shop", run: (ctx) => { ctx.status = 503; } }).done;
    now = 25 * HOUR;
    assert.equal(gate.registry.isKnown("shop"), false);
    gate.registry.accept("shop");
    now += 23 * HOUR;
    await gate.send("/graphql", { token: "shop" }).done;
    now += 23 * HOUR;
    assert.equal(gate.registry.isKnown("shop"), true);
  });

  test("reads with a lane of their own take no place in the common queue", async (t) => {
    const gate = createGate(t, { env: { REQUEST_GATE_MAX_ACTIVE: "1", REQUEST_GATE_MAX_WAITING: "0" }, valid: ["shop"] });
    gate.registry.accept("shop");
    const hold = Promise.withResolvers();
    const run = () => hold.promise;
    const reads = [
      gate.send("/graphql", { token: "shop", query: { storefront: "catalog" }, run }),
      gate.send("/graphql", { token: "shop", query: { storefront: "checkout" }, run }),
      gate.send("/api/storefront/catalog-state", { token: "shop", method: "GET", run }),
      gate.send("/graphql", { token: "shop", run }),
    ];
    await flush();
    assert.deepEqual(reads.map(({ passed }) => passed), [1, 1, 1, 1]);
    assertRefused(await gate.send("/graphql", { token: "shop" }).done, 503, "BUSY");
    hold.resolve();
    await Promise.all(reads.map(({ done }) => done));
  });

  test("webhooks pass with their own header and are never remembered", async (t) => {
    const hold = Promise.withResolvers();
    const gate = createGate(t, { env: ONE_PLACE, authenticate: () => hold.promise });
    const active = gate.send("/graphql", { token: "refresh-secret", run: () => hold.promise });
    const flood = Array.from({ length: 9 }, (_, index) => gate.send("/graphql", { token: `random-${index}` }));
    await flush();
    assert.equal(active.passed, 1);
    const carrier = { "x-np-key": "carrier-key" };
    assert.equal((await gate.send("/api/order-tracking/webhook", { headers: carrier }).done).status, 200);
    assert.equal(
      (await gate.send("/api/order-tracking/webhook", { headers: carrier, token: "other" }).done).status,
      200
    );
    const headers = { "x-telegram-bot-api-secret-token": "telegram-key" };
    assert.equal((await gate.send("/api/order-telegram/webhook", { headers }).done).status, 200);
    assertRefused(await gate.send("/api/order-telegram/webhook").done, 401, "UNAUTHORIZED");
    assert.equal(gate.registry.size(), 0);
    hold.resolve();
    await Promise.all([active, ...flood].map(({ done }) => done));
  });

  test("log mode lets everything through at once and sums up what it saw to refuse", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const env = { REQUEST_GATE_MODE: "log", REQUEST_GATE_MAX_ACTIVE: "1", REQUEST_GATE_MAX_WAITING: "0" };
    const gate = createGate(t, { env, valid: ["shop-token"] });
    gate.registry.accept("revoked-token");
    const hold = Promise.withResolvers();
    const after = (status) => async (ctx) => {
      await hold.promise;
      ctx.status = status;
    };
    const large = { "content-length": "300000" };
    const carrier = { "x-np-key": "carrier-key" };
    const requests = [
      [200, gate.send("/api/products", { run: after(200) })],
      [401, gate.send("/api/products", { run: after(401) })],
      [200, gate.send("/graphql", { headers: large, run: after(200) })],
      [401, gate.send("/graphql", { token: "random-token", headers: large, run: after(401) })],
      [401, gate.send("/graphql", { token: "random-token", run: after(401) })],
      [401, gate.send("/graphql", { token: "revoked-token", run: after(401) })],
      [401, gate.send("/api/order-tracking/webhook", { headers: carrier, token: "other-token", run: after(401) })],
      [200, gate.send("/graphql", { token: "shop-token", run: after(200) })],
      [200, gate.send("/graphql", { token: "shop-token", run: after(200) })],
      [503, gate.send("/graphql", { token: "shop-token", run: after(503) })],
    ];
    assert.ok(requests.every(([, { passed }]) => passed === 1));
    hold.resolve();
    for (const [status, { done }] of requests) assert.equal((await done).status, status);
    assert.deepEqual(gate.checks, []);
    assert.equal(gate.registry.isKnown("shop-token"), true);
    assert.equal(gate.registry.isKnown("revoked-token"), false);
    assert.deepEqual(gate.logs, []);
    t.mock.timers.tick(60_000);
    assert.equal(gate.logs.length, 1);
    assert.match(
      gate.logs[0],
      /would have refused 5 requests: no credentials \/api\/products 2, body too large \/graphql 2, invalid credentials \/graphql 1$/
    );
    t.mock.timers.tick(600_000);
    assert.equal(gate.logs.length, 1);

    assert.equal((await gate.send("/graphql", { token: "shop-token" }).done).status, 200);
    t.mock.timers.tick(60_000);
    assert.equal(gate.logs.length, 1);
  });

  test("log mode counts a caller Strapi let in without an API token", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const gate = createGate(t, { env: { REQUEST_GATE_MODE: "log" }, valid: ["shop"], users: ["user-jwt"] });
    const send = (path, options) => gate.send(path, options).done;
    for (let index = 0; index < 3; index++) await send("/api/orders", { token: "user-jwt" });
    await send("/graphql", { token: "user-jwt", run: answer(503) });
    await send("/graphql", { token: "user-jwt", run: answer(401) });
    await send("/graphql", { token: "shop" });
    await send("/api/storefront/reviews", { token: "refresh-secret" });
    await send("/api/order-tracking/webhook", { headers: { "x-np-key": "key" }, token: "user-jwt" });
    await send("/api/nowhere", { token: "random", run: answer(404) });
    assert.deepEqual(gate.checks, []);
    assert.equal(gate.registry.isKnown("user-jwt"), false);
    t.mock.timers.tick(60_000);
    assert.deepEqual(gate.logs, [
      "In the last minute the request gate would have refused 5 requests: " +
        "not an API token /api/orders 3, not an API token /graphql 1, invalid credentials /graphql 1",
    ]);
  });

  test("log mode survives a failure of its own bookkeeping, before and after the answer", async (t) => {
    let now = 0;
    t.mock.method(Date, "now", () => now);
    const gate = createGate(t, { env: { REQUEST_GATE_MODE: "log" }, valid: ["shop"] });
    const fail = () => {
      throw new Error("lookup of random-token failed");
    };
    for (const method of ["isKnown", "accept"]) {
      const broken = t.mock.method(gate.registry, method, fail);
      const request = gate.send("/graphql", { token: "shop" });
      assert.equal((await request.done).status, 200);
      assert.equal(request.passed, 1);
      assert.equal(broken.mock.callCount(), 1);
      broken.mock.restore();
      now += 61_000;
    }
    assert.equal(gate.logs.length, 2);
    assert.doesNotMatch(gate.logs.join(), /random-token/);
  });

  test("a refusal for lack of room says that the request did not start", async (t) => {
    const hold = Promise.withResolvers();
    const gate = createGate(t, { env: ONE_PLACE, valid: ["shop"], authenticate: () => hold.promise });
    gate.registry.accept("shop");
    const active = gate.send("/graphql", { token: "shop", run: () => hold.promise });
    const flood = Array.from({ length: 9 }, (_, index) => gate.send("/graphql", { token: `random-${index}` }));
    for (const path of ["/graphql", "/api/products"]) {
      for (const token of ["shop", "late"]) {
        const request = gate.send(path, { token });
        assert.equal((await request.done).status, 503);
        assert.deepEqual([request.ctx.sent[NOT_STARTED], request.ctx.sent["retry-after"]], ["1", "1"]);
        assert.equal(request.passed, 0);
      }
    }
    hold.resolve();
    for (const { done } of [active, ...flood]) assert.equal((await done).sent[NOT_STARTED], undefined);
  });

  test("an answer to a request that started is never marked as not started", async (t) => {
    const gate = createGate(t, { env: { REQUEST_GATE_MAX_ACTIVE: "1" }, valid: ["shop", "new"] });
    gate.registry.accept("shop");
    const hold = Promise.withResolvers();
    const active = gate.send("/graphql", { token: "shop", run: () => hold.promise });
    const failed = gate.send("/graphql", { token: "shop", run: answer(503) });
    const thrown = gate.send("/graphql", { token: "shop", run: () => { throw new Error("The handler failed"); } });
    await flush();
    assert.deepEqual([failed.passed, thrown.passed], [0, 0]);
    hold.resolve();
    await active.done;
    assert.equal((await failed.done).status, 503);
    await assert.rejects(thrown.done, /The handler failed/);
    const unknown = gate.send("/api/orders", { token: "new", run: answer(503) });
    const webhook = gate.send("/api/order-tracking/webhook", { headers: { "x-np-key": "key" }, run: answer(503) });
    for (const { done } of [unknown, webhook]) assert.equal((await done).status, 503);
    for (const request of [active, failed, thrown, unknown, webhook]) {
      assert.equal(request.passed, 1);
      assert.equal(NOT_STARTED in request.ctx.sent, false);
    }
  });

  test("a gate that refuses nothing marks nothing", async (t) => {
    for (const mode of ["log", "off"]) {
      const gate = createGate(t, { env: { ...ONE_PLACE, REQUEST_GATE_MODE: mode }, valid: ["shop"] });
      gate.registry.accept("shop");
      const hold = Promise.withResolvers();
      const active = gate.send("/graphql", { token: "shop", run: () => hold.promise });
      for (const options of [{}, { token: "random" }, { token: "shop" }]) {
        const { ctx, done, passed } = gate.send("/graphql", { ...options, run: answer(503) });
        await done;
        assert.deepEqual([ctx.status, passed, ctx.sent], [503, 1, {}]);
      }
      hold.resolve();
      await active.done;
    }
  });

  test("a known caller waits no longer than the storefront does", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const gate = createGate(t, { valid: ["shop"] });
    gate.registry.accept("shop");
    const hold = Promise.withResolvers();
    const running = Array.from({ length: 6 }, () => gate.send("/graphql", { token: "shop", run: () => hold.promise }));
    const waiting = gate.send("/graphql", { token: "shop" });
    t.mock.timers.tick(999);
    await flush();
    assert.equal(waiting.ctx.status, 404);
    t.mock.timers.tick(1);
    await flush();
    assertRefused(waiting.ctx, 503, "BUSY");
    assert.equal(waiting.passed, 0);
    hold.resolve();
    await Promise.all(running.map(({ done }) => done));
  });

  test("switched off, the gate checks nothing", async (t) => {
    const gate = createGate(t, { env: { REQUEST_GATE_MODE: "off" } });
    const request = gate.send("/graphql", { headers: { "content-length": "999999999" } });
    assert.equal((await request.done).status, 200);
    assert.equal(request.passed, 1);
  });

  test("a fault in the gate's own logic lets the request through and is logged once a minute without details", async (t) => {
    let now = 1_000_000;
    t.mock.method(Date, "now", () => now);
    const gate = createGate(t, { valid: ["shop"] });
    const broken = { path: "/graphql", res: new EventEmitter(), get headers() { throw new TypeError("no headers"); } };
    let passed = 0;
    await gate.middleware(broken, async () => { passed++; });
    assert.equal(passed, 1);
    t.mock.method(gate.registry, "isKnown", () => {
      throw new Error("lookup of random-token failed");
    });
    for (let index = 0; index < 12; index++) {
      assert.equal((await gate.send("/graphql", { token: "random-token" }).done).status, 200);
    }
    assert.deepEqual(gate.logs, ["The request gate failed on a request it let through: TypeError"]);
    now += 61_000;
    const gone = gate.send("/graphql", { token: "random-token" });
    gate.leave(gone);
    await gone.done;
    assert.deepEqual([gone.passed, gate.logs.length], [0, 1]);
    await gate.send("/graphql", { token: "random-token" }).done;
    assert.equal(gate.logs.length, 2);
    assert.doesNotMatch(gate.logs.join(), /random-token/);
    assert.deepEqual(gate.checks, []);
  });

  test("a check that fails refuses its callers, is summed up and logs the kind of error once a minute", async (t) => {
    let now = 1_000_000;
    t.mock.method(Date, "now", () => now);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let failure = Object.assign(new Error("lookup of random-token failed"), { code: "53300" });
    const gate = createGate(t, { authenticate: () => Promise.reject(failure) });
    for (const path of ["/graphql", "/graphql", "/api/orders"]) {
      const request = gate.send(path, { token: "random-token" });
      assertRefused(await request.done, 503, "BUSY");
      assert.equal(request.passed, 0);
    }
    assert.deepEqual(gate.logs, ["The request gate refused requests whose credential it could not check: 53300"]);
    t.mock.timers.tick(60_000);
    assert.equal(
      gate.logs[1],
      "In the last minute the request gate refused 3 requests: " +
        "credential check failed /graphql 2, credential check failed /api/orders 1"
    );
    now += 61_000;
    failure = new TypeError("random-token is not a token");
    assertRefused(await gate.send("/graphql", { token: "random-token" }).done, 503, "BUSY");
    assert.match(gate.logs[2], /could not check: TypeError$/);
    assert.equal(gate.logs.length, 3);
    assert.doesNotMatch(gate.logs.join(), /random-token/);
  });

  test("a known caller is admitted while every check fails", async (t) => {
    const gate = createGate(t, { valid: ["shop"], authenticate: () => Promise.reject(new Error("no connection")) });
    gate.registry.accept("shop");
    assertRefused(await gate.send("/graphql", { token: "random" }).done, 503, "BUSY");
    for (const token of ["shop", "refresh-secret"]) {
      for (const path of ["/graphql", "/api/orders"]) {
        const request = gate.send(path, { token });
        assert.equal((await request.done).status, 200);
        assert.equal(request.passed, 1);
      }
    }
    assert.deepEqual(gate.checks, ["random"]);
  });

  test("a refusal has the shape its reader expects: GraphQL errors or a plain error", async (t) => {
    const gate = createGate(t, { env: ONE_PLACE, valid: ["shop"] });
    gate.registry.accept("shop");
    const hold = Promise.withResolvers();
    const active = gate.send("/graphql", { token: "shop", run: () => hold.promise });
    const large = { "content-length": "999999999" };
    for (const [options, status, code, error = code] of [
      [{}, 401, "UNAUTHORIZED"],
      [{ token: "random" }, 401, "UNAUTHORIZED", INVALID],
      [{ token: "shop", headers: large }, 413, "PAYLOAD_TOO_LARGE"],
      [{ token: "shop" }, 503, "BUSY"],
    ]) {
      for (const path of ["/graphql", "/GraphQL/"]) {
        const { ctx, done } = gate.send(path, { ...options, query: { storefront: "other" } });
        await done;
        assert.equal(ctx.status, status);
        assert.deepEqual(ctx.body.errors.map(({ extensions }) => extensions), [{ code }]);
        assert.equal(ctx.sent["retry-after"], status === 503 ? "1" : undefined);
        assert.equal(ctx.sent[NOT_STARTED], status === 503 ? "1" : undefined);
      }
      assertRefused(await gate.send("/api/products", options).done, status, error);
    }
    hold.resolve();
    await active.done;
  });

  test("requests with one unknown token share its check and its place in the queue", async (t) => {
    const hold = Promise.withResolvers();
    const gate = createGate(t, { valid: ["shop"], authenticate: () => hold.promise });
    const burst = Array.from({ length: 20 }, () => gate.send("/api/products", { token: "shop" }));
    const others = Array.from({ length: 8 }, (_, index) => gate.send("/api/products", { token: `random-${index}` }));
    assertRefused(await gate.send("/api/products", { token: "random-8" }).done, 503, "BUSY");
    assert.deepEqual(gate.checks, ["shop"]);
    hold.resolve();
    for (const { done } of burst) assert.equal((await done).status, 200);
    for (const { done } of others) assertRefused(await done, 401, INVALID);
    assert.equal(gate.checks.filter((token) => token === "shop").length, 1);
    assert.equal(gate.running.peak, 1);
  });

  test("at most 64 requests share a check, and one that leaves gives its place back", async (t) => {
    const hold = Promise.withResolvers();
    const env = { REQUEST_GATE_MAX_WAITING: "64" };
    const gate = createGate(t, { env, valid: ["shop"], authenticate: () => hold.promise });
    const listeners = ({ res }) => res.listenerCount("close");
    const burst = Array.from({ length: 64 }, () => gate.send("/graphql", { token: "shop" }));
    const refuseNext = async () => {
      const over = gate.send("/graphql", { token: "shop" });
      assertRefused(await over.done, 503, "BUSY");
      assert.deepEqual([over.passed, listeners(over)], [0, 0]);
    };
    await refuseNext();
    assert.ok(burst.every((request) => listeners(request) === 1));
    const gone = burst.splice(0, 2);
    gone.forEach(gate.leave);
    await Promise.all(gone.map(({ done }) => done));
    burst.push(gate.send("/graphql", { token: "shop" }), gate.send("/graphql", { token: "shop" }));
    await refuseNext();
    assert.deepEqual(gate.checks, ["shop"]);
    hold.resolve();
    for (const { done } of burst) assert.equal((await done).status, 200);
    assert.ok([...gone, ...burst].every((request) => listeners(request) === 0));
    assert.deepEqual(gone.map(({ passed }) => passed), [0, 0]);
    assert.deepEqual(gate.checks, ["shop"]);
  });

  test("a bad token sent many times at once is checked once, and again when it comes back", async (t) => {
    const gate = createGate(t, { authenticate: () => new Promise(setImmediate) });
    for (const round of [1, 2]) {
      const flood = Array.from({ length: 20 }, () => gate.send("/api/products", { token: "random" }));
      for (const { done } of flood) assertRefused(await done, 401, INVALID);
      assert.equal(gate.checks.length, round);
    }
  });

  test("a shared check waits for its place while anyone needs it and gives it up when all have left", async (t) => {
    const hold = Promise.withResolvers();
    const gate = createGate(t, { valid: ["shop", "gone"], authenticate: (token) => token === "random" && hold.promise });
    const active = gate.send("/api/products", { token: "random" });
    const shop = [gate.send("/api/products", { token: "shop" }), gate.send("/api/products", { token: "shop" })];
    const gone = [gate.send("/api/products", { token: "gone" }), gate.send("/api/products", { token: "gone" })];
    const waiting = Array.from({ length: 6 }, (_, index) => gate.send("/api/products", { token: `random-${index}` }));
    assertRefused(await gate.send("/api/products", { token: "late" }).done, 503, "BUSY");
    gate.leave(shop[0]);
    gone.forEach(gate.leave);
    await Promise.all(gone.map(({ done }) => done));
    const late = gate.send("/api/products", { token: "late" });
    assertRefused(await gate.send("/api/products", { token: "later" }).done, 503, "BUSY");
    hold.resolve();
    assert.equal((await shop[1].done).status, 200);
    assertRefused(await late.done, 401, INVALID);
    await Promise.all([active, shop[0], ...waiting].map(({ done }) => done));
    assert.equal(shop[0].passed, 0);
    assert.equal(gate.checks.includes("gone"), false);
  });

  test("a client that returns right after leaving the queue gets a check of its own", async (t) => {
    const hold = Promise.withResolvers();
    const gate = createGate(t, { valid: ["shop"], authenticate: (token) => token === "random" && hold.promise });
    const active = gate.send("/graphql", { token: "random" });
    gate.leave(gate.send("/graphql", { token: "shop" }));
    const back = gate.send("/graphql", { token: "shop" });
    await flush();
    const joined = gate.send("/graphql", { token: "shop" });
    hold.resolve();
    assert.equal((await back.done).status, 200);
    assert.equal((await joined.done).status, 200);
    await active.done;
    assert.deepEqual(gate.checks, ["random", "shop"]);
  });

  test("a check that fails refuses every one of its callers and leaves nothing behind", async (t) => {
    let broken = true;
    const gate = createGate(t, {
      valid: ["shop"],
      authenticate: async () => {
        await new Promise(setImmediate);
        if (broken) throw new Error("no connection");
      },
    });
    const burst = Array.from({ length: 64 }, () => gate.send("/api/products", { token: "shop" }));
    gate.leave(burst[0]);
    for (const { done } of burst.slice(1)) assertRefused(await done, 503, "BUSY");
    await burst[0].done;
    assert.ok(burst.every(({ passed, res }) => passed === 0 && res.listenerCount("close") === 0));
    assert.equal(gate.checks.length, 1);
    // Nobody is left to hear that this one failed.
    const gone = gate.send("/api/products", { token: "gone" });
    gate.leave(gone);
    await gone.done;
    await flush();
    broken = false;
    assertRefused(await gate.send("/api/products", { token: "random" }).done, 401, INVALID);
    assert.equal((await gate.send("/api/products", { token: "shop" }).done).status, 200);
    assert.deepEqual(gate.checks, ["shop", "gone", "random", "shop"]);
  });

  test("a user's token is refused and never becomes known", async (t) => {
    const gate = createGate(t, { users: ["user-jwt"] });
    const request = gate.send("/graphql", { token: "user-jwt" });
    assertRefused(await request.done, 401, INVALID);
    assert.equal(request.passed, 0);

    const watching = createGate(t, { env: { REQUEST_GATE_MODE: "log" }, users: ["user-jwt"] });
    assert.equal((await watching.send("/graphql", { token: "user-jwt" }).done).status, 200);
    await flush();
    assert.deepEqual([gate.registry.size(), watching.registry.size()], [0, 0]);
  });

  test("a known token survives a 403 and is forgotten after a 401", async (t) => {
    const gate = createGate(t, { valid: ["shop"] });
    gate.registry.accept("shop");
    const answer = (status) => (ctx) => {
      ctx.status = status;
      ctx.state.auth = undefined;
    };
    await gate.send("/api/orders", { token: "shop", run: answer(403) }).done;
    assert.equal(gate.registry.isKnown("shop"), true);
    await gate.send("/api/orders", { token: "shop", run: answer(401) }).done;
    assert.equal(gate.registry.isKnown("shop"), false);
  });

  test("the mode is logged at start-up, with a warning when its value is not recognised", async (t) => {
    const uncounted = "log, full queues and unknown tokens on requests Strapi did not authenticate are not counted";
    for (const [value, mode] of [[undefined, "enforce"], ["enforce", "enforce"], [" LOG ", uncounted], ["off", "off"]]) {
      const gate = createGate(t, { env: value === undefined ? {} : { REQUEST_GATE_MODE: value } });
      assert.deepEqual(gate.infos, [`Request gate mode: ${mode}`]);
      assert.deepEqual(gate.logs, []);
    }
    const gate = createGate(t, { env: { REQUEST_GATE_MODE: "logg-abcdefghijklmnopqrstuvwxyz" } });
    assert.match(gate.infos[0], /\benforce$/);
    assert.equal(gate.logs.length, 1);
    assert.match(gate.logs[0], /"logg-abcdefghijklmno".*enforce/);
    assert.doesNotMatch(gate.logs[0] + gate.infos[0], /mnop/);
    assertRefused(await gate.send("/graphql").done, 401, "UNAUTHORIZED");
  });

  test("a limit that would let no known caller in keeps its default, with a warning at start-up", async (t) => {
    for (const value of ["0", " 0 ", "-1", "0.5"]) {
      const gate = createGate(t, { env: { REQUEST_GATE_MAX_ACTIVE: value, REQUEST_GATE_MAX_WAITING: "0" }, valid: ["shop"] });
      assert.deepEqual(gate.logs, ["REQUEST_GATE_MAX_ACTIVE must be at least 1, the request gate will use 6"]);
      gate.registry.accept("shop");
      const hold = Promise.withResolvers();
      const running = Array.from({ length: 6 }, () => gate.send("/graphql", { token: "shop", run: () => hold.promise }));
      await flush();
      assert.ok(running.every(({ passed }) => passed === 1));
      assertRefused(await gate.send("/graphql", { token: "shop" }).done, 503, "BUSY");
      hold.resolve();
      await Promise.all(running.map(({ done }) => done));
      assert.equal(gate.logs.length, 1);
    }
    for (const value of ["", "1", "many"]) {
      assert.deepEqual(createGate(t, { env: { REQUEST_GATE_MAX_ACTIVE: value } }).logs, []);
    }
  });

  test("enforce mode sums up what it refused, at most once a minute", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const gate = createGate(t, { valid: ["shop"] });
    for (let index = 0; index < 3; index++) await gate.send("/api/products").done;
    await gate.send("/graphql", { token: "random-token" }).done;
    await gate.send("/graphql", { token: "shop" }).done;
    assert.deepEqual(gate.logs, []);
    t.mock.timers.tick(60_000);
    assert.equal(gate.logs.length, 1);
    assert.match(gate.logs[0], /gate refused 4 requests: no credentials \/api\/products 3, invalid credentials \/graphql 1$/);
    t.mock.timers.tick(600_000);
    assert.equal(gate.logs.length, 1);
    await gate.send("/graphql").done;
    t.mock.timers.tick(60_000);
    assert.equal(gate.logs.length, 2);
  });
});

describe("credential checks shared by the gate and the storefront lanes", { timeout: 10_000 }, () => {
  const lanes = {
    checkout: ["/graphql", { query: { storefront: "checkout" } }],
    catalog: ["/graphql", { query: { storefront: "catalog" } }],
    state: ["/api/storefront/catalog-state", { method: "GET" }],
  };
  const LANE_BUSY = { errors: [{ message: "Catalog temporarily unavailable" }] };
  const sendTo = (gate, lane, options) => gate.send(lanes[lane][0], { ...lanes[lane][1], ...options });

  for (const mode of ["off", "log"]) {
    test(`with the gate on "${mode}", unknown tokens on every lane are checked one at a time`, async (t) => {
      const hold = Promise.withResolvers();
      const gate = createGate(t, { env: { REQUEST_GATE_MODE: mode }, lanes: true, authenticate: () => hold.promise });
      const flood = Array.from({ length: 20 }, (_, index) =>
        sendTo(gate, ["checkout", "state", "catalog"][index % 3], { token: `random-${index}` })
      );
      await flush();
      assert.deepEqual(gate.checks, ["random-0"]);
      const refused = flood.slice(9);
      for (const { ctx, done } of refused) {
        await done;
        assert.equal(ctx.status, 503);
        assert.equal(ctx.sent["retry-after"], "1");
        assert.equal(ctx.sent["cache-control"], "no-store");
        assert.deepEqual(ctx.body, ctx.path === "/graphql" ? LANE_BUSY : { error: "BUSY" });
      }
      hold.resolve();
      for (const { done } of flood.slice(0, 9)) {
        const ctx = await done;
        assert.deepEqual([ctx.status, ctx.body], [401, { error: INVALID }]);
      }
      assert.equal(gate.running.peak, 1);
      assert.equal(gate.checks.length, 9);
      assert.ok(flood.every(({ passed }) => passed === 0));
    });

    test(`with the gate on "${mode}", requests with one unknown token share a check across the lanes`, async (t) => {
      const hold = Promise.withResolvers();
      const gate = createGate(t, {
        env: { REQUEST_GATE_MODE: mode },
        lanes: true,
        valid: ["shop"],
        authenticate: () => hold.promise,
      });
      const burst = Array.from({ length: 20 }, (_, index) =>
        sendTo(gate, index % 2 ? "state" : "catalog", { token: "shop" })
      );
      await flush();
      assert.deepEqual(gate.checks, ["shop"]);
      hold.resolve();
      for (const { done } of burst) assert.equal((await done).status, 200);
      assert.ok(burst.every(({ passed }) => passed === 1));
      // The check, then one authentication by each catalog read inside its queue.
      assert.equal(gate.checks.length, 11);
    });
  }

  test("in log mode random tokens outside the lanes take no place from a lane's own check", async (t) => {
    const hold = Promise.withResolvers();
    const gate = createGate(t, { env: { REQUEST_GATE_MODE: "log" }, lanes: true, valid: ["shop"] });
    const flood = Array.from({ length: 20 }, (_, index) =>
      gate.send("/graphql", { token: `random-${index}`, run: () => hold.promise })
    );
    await flush();
    assert.ok(flood.every(({ passed }) => passed === 1));
    assert.deepEqual(gate.checks, []);
    for (const lane of Object.keys(lanes)) {
      gate.registry.reject("shop");
      gate.checks.length = 0;
      assert.equal((await sendTo(gate, lane, { token: "shop" }).done).status, 200, lane);
      // The lane's check, then the authentication of a read inside its queue.
      assert.deepEqual(gate.checks, lane === "state" ? ["shop"] : ["shop", "shop"], lane);
    }
    hold.resolve();
    await Promise.all(flood.map(({ done }) => done));
  });

  test("a lane that has no room does not mark its answer", async (t) => {
    const gate = createGate(t, { lanes: true, valid: ["shop"] });
    gate.registry.accept("shop");
    const hold = Promise.withResolvers();
    const reads = Array.from({ length: 5 }, () => sendTo(gate, "checkout", { token: "shop", run: () => hold.promise }));
    const { ctx, done } = sendTo(gate, "checkout", { token: "shop" });
    await done;
    assert.deepEqual([ctx.status, ctx.body, ctx.sent["retry-after"]], [503, LANE_BUSY, "1"]);
    assert.equal(NOT_STARTED in ctx.sent, false);
    hold.resolve();
    await Promise.all(reads.map((read) => read.done));
  });

  test("with the gate off, a user's token gets the lane's own refusal and stays unknown", async (t) => {
    const gate = createGate(t, { env: { REQUEST_GATE_MODE: "off" }, lanes: true, users: ["user-jwt"] });
    for (const lane of Object.keys(lanes)) {
      const request = sendTo(gate, lane, { token: "user-jwt" });
      const ctx = await request.done;
      assert.deepEqual([ctx.status, ctx.body, request.passed], [401, { error: INVALID }, 0], lane);
      assert.equal(ctx.sent["cache-control"], "no-store", lane);
    }
    assert.equal(gate.registry.size(), 0);
  });

  test("a lane refuses a request without a token at once, whatever the public role may do", async (t) => {
    for (const mode of ["enforce", "log", "off"]) {
      const gate = createGate(t, { env: { REQUEST_GATE_MODE: mode }, lanes: true, publicRole: true, valid: ["shop"] });
      gate.registry.accept("shop");
      const hold = Promise.withResolvers();
      const read = () => sendTo(gate, "checkout", { token: "shop", run: () => hold.promise });
      const reads = Array.from({ length: 4 }, read);
      await flush();
      gate.checks.length = 0;
      for (const lane of Object.keys(lanes)) {
        for (const headers of [{}, { authorization: "Bearer" }, { authorization: "Basic abc" }]) {
          const flood = Array.from({ length: 10 }, () => sendTo(gate, lane, { headers }));
          for (const { ctx, done, passed } of flood) {
            await done;
            assert.deepEqual([ctx.status, passed, ctx.sent["cache-control"]], [401, 0, "no-store"], `${mode} ${lane}`);
            if (mode !== "enforce") assert.deepEqual(ctx.body, { error: INVALID });
          }
        }
      }
      assert.deepEqual(gate.checks, []);
      // The last place of the checkout queue is still free.
      reads.push(read());
      await flush();
      assert.equal(reads[4].ctx.status, 404);
      hold.resolve();
      for (const { done } of reads) assert.equal((await done).status, 200);
    }
  });

  test("with the gate off, a publication read forgets a token Strapi no longer accepts", async (t) => {
    const gate = createGate(t, { env: { REQUEST_GATE_MODE: "off" }, lanes: true });
    gate.registry.accept("shop");
    await sendTo(gate, "state", { token: "shop", run: answer(403) }).done;
    assert.equal(gate.registry.isKnown("shop"), true);
    await sendTo(gate, "state", { token: "shop", run: answer(401) }).done;
    assert.equal(gate.registry.isKnown("shop"), false);
  });

  test("a check that fails in a lane asks for a retry, unmarked, and frees its place", async (t) => {
    let broken = true;
    const gate = createGate(t, {
      env: { REQUEST_GATE_MODE: "off" },
      lanes: true,
      valid: ["shop"],
      authenticate: () => {
        if (broken) throw Object.assign(new Error("lookup of shop failed"), { code: "53300" });
      },
    });
    for (const lane of Object.keys(lanes)) {
      const { ctx, done, passed } = sendTo(gate, lane, { token: "shop" });
      await done;
      assert.deepEqual([ctx.status, passed], [503, 0], lane);
      assert.deepEqual(ctx.sent, { "cache-control": "no-store", "retry-after": "1" }, lane);
      assert.deepEqual(ctx.body, lane === "state" ? { error: "BUSY" } : LANE_BUSY, lane);
    }
    // The publication lane and the GraphQL lanes each report for themselves.
    assert.deepEqual(gate.logs, Array(2).fill("A storefront lane could not check a credential: 53300"));
    broken = false;
    for (const lane of Object.keys(lanes)) {
      assert.equal((await sendTo(gate, lane, { token: "shop" }).done).status, 200);
    }
  });
});

describe("the gate in a running CMS", { skip: SKIP_REASON }, () => {
  let app;
  let token;
  let tokenId;

  const call = async (path, { bearer, method = "POST", body = { query: "{ __typename }" }, headers = {} } = {}) => {
    const response = await fetch(app.url + path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(bearer && { authorization: `Bearer ${bearer}` }),
        ...headers,
      },
      body: method === "GET" ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
  };
  const refused = ({ status, body, headers }, error) =>
    status === 401 &&
    (body?.errors?.[0].extensions.code ?? body?.error?.name ?? body?.error) === error &&
    headers.get("cache-control") === "no-store";
  const createToken = (name) =>
    app.strapi.service("admin::api-token-content-api").create({
      name,
      type: "custom",
      lifespan: null,
      permissions: ["api::brand.brand.find", "api::product.product.find"],
    });
  const createContext = (bearer) => {
    const headers = bearer ? { authorization: `Bearer ${bearer}` } : {};
    return {
      path: "/graphql",
      method: "POST",
      query: { storefront: "checkout" },
      request: { header: headers },
      get: (name) => headers[name] ?? "",
      res: Object.assign(new EventEmitter(), { destroyed: false }),
      state: { route: { info: { type: "content-api" } } },
      set() {},
      unauthorized(message) {
        this.status = 401;
        this.body = { error: message };
      },
    };
  };

  before(async () => {
    app = await startStrapi({
      name: "request_gate",
      listen: true,
      env: {
        STOREFRONT_REVALIDATE_URL: "",
        STOREFRONT_REVALIDATE_SECRET: "refresh-secret",
        ORDER_TRACKING_WEBHOOK_SECRET: "",
        ORDER_TELEGRAM_WEBHOOK_SECRET: "",
        REQUEST_GATE_MODE: "",
        REQUEST_GATE_MAX_ACTIVE: "1",
        REQUEST_GATE_MAX_WAITING: "0",
      },
    });
    const created = await createToken("Gate shop");
    token = created.accessKey;
    tokenId = created.id;
  });

  after(() => app?.stop());

  test("no credentials and an invalid token are refused on GraphQL and on the content API", async () => {
    for (const path of ["/graphql", "/graphql?storefront=catalog", "/api/brands", "/api/nowhere", "/GraphQL/"]) {
      const method = path.startsWith("/api") ? "GET" : "POST";
      assert.ok(refused(await call(path, { method }), "UNAUTHORIZED"), path);
      const invalid = path.startsWith("/api") ? "UnauthorizedError" : "UNAUTHORIZED";
      assert.ok(refused(await call(path, { method, bearer: "random" }), invalid), path);
    }
    assert.equal(getRegistry(app.strapi).size(), 0);
  });

  test("a random token is refused before its body arrives", async () => {
    const socket = connect(new URL(app.url).port, "127.0.0.1");
    const answered = new Promise((resolve, reject) => socket.once("data", resolve).once("error", reject));
    socket.write(
      "POST /graphql HTTP/1.1\r\nHost: cms\r\nAuthorization: Bearer slow\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{"
    );
    assert.match(String(await answered), /^HTTP\/1\.1 401 /);
    socket.destroy();
  });

  test("a real token passes everywhere, becomes known and is forgotten once it is revoked", async () => {
    const registry = getRegistry(app.strapi);
    const first = await call("/graphql", { bearer: token });
    assert.deepEqual(first.body, { data: { __typename: "Query" } });
    assert.equal(registry.isKnown(token), true);
    assert.equal((await call("/api/brands", { method: "GET", bearer: token })).status, 200);
    assert.equal((await call("/graphql?storefront=catalog", { bearer: token })).status, 200);
    assert.equal((await call("/graphql?storefront=checkout", { bearer: token })).status, 200);
    assert.equal((await call("/api/storefront/catalog-state", { method: "GET", bearer: token })).status, 200);
    assert.equal(registry.isKnown(token), true);
    assert.equal(registry.size(), 1);

    await app.strapi.service("admin::api-token-content-api").revoke(tokenId);
    assert.equal((await call("/graphql", { bearer: token })).status, 401);
    assert.equal(registry.isKnown(token), false);
    assert.ok(refused(await call("/graphql", { bearer: token }), "UNAUTHORIZED"));
  });

  test("a token of a registered user is refused by the gate and by a lane behind it", async () => {
    const { strapi } = app;
    const role = await strapi.db.query("plugin::users-permissions.role").findOne({ where: { type: "authenticated" } });
    const user = await strapi.plugin("users-permissions").service("user").add({
      username: "visitor",
      email: "visitor@example.com",
      password: "Test-password-1",
      provider: "local",
      confirmed: true,
      role: role.id,
    });
    const jwt = await strapi.plugin("users-permissions").service("jwt").issue({ id: user.id });
    const direct = createContext(jwt);
    await strapi.auth.authenticate(direct, () => {});
    assert.equal(direct.state.auth.strategy.name, "users-permissions");

    assert.ok(refused(await call("/graphql", { bearer: jwt }), "UNAUTHORIZED"));
    const ctx = createContext(jwt);
    await catalogReads({}, { strapi })(ctx, () => assert.fail("The lane let a user in"));
    assert.deepEqual([ctx.status, ctx.body], [401, { error: INVALID }]);
    assert.equal(getRegistry(strapi).isKnown(jwt), false);
  });

  test("a bearer Strapi does not accept never gets the rights of the public role", async () => {
    const { strapi } = app;
    const role = await strapi.db.query("plugin::users-permissions.role").findOne({ where: { type: "public" } });
    const permissions = strapi.db.query("plugin::users-permissions.permission");
    const { id } = await permissions.create({ data: { action: "api::brand.brand.find", role: role.id } });
    try {
      const anonymous = createContext();
      await strapi.auth.authenticate(anonymous, () => {});
      assert.equal(anonymous.state.auth.strategy.name, "users-permissions");
      const nobody = await strapi.plugin("users-permissions").service("jwt").issue({ purpose: "none" });
      for (const bearer of ["random", nobody]) {
        const ctx = createContext(bearer);
        await strapi.auth.authenticate(ctx, () => assert.fail("The bearer was let in"));
        assert.deepEqual([ctx.status, ctx.state.auth], [401, undefined]);
      }
    } finally {
      await permissions.delete({ where: { id } });
    }
  });

  test("a refusal for lack of room reaches the caller marked, an answer to a started request does not", async () => {
    const { accessKey: bearer } = await createToken("Busy shop");
    const reads = [
      ["/graphql", "POST", { data: { __typename: "Query" } }],
      ["/api/brands", "GET"],
    ];
    const assertAdmitted = async () => {
      for (const [path, method, body] of reads) {
        const admitted = await call(path, { method, bearer });
        assert.equal(admitted.status, 200, path);
        if (body) assert.deepEqual(admitted.body, body);
        assert.equal(admitted.headers.has(NOT_STARTED), false, path);
      }
    };
    await assertAdmitted();

    const query = JSON.stringify({ query: "{ __typename }" });
    const arrived = once(app.strapi.server.httpServer, "request");
    const socket = connect(new URL(app.url).port, "127.0.0.1");
    try {
      // Holds the only place: the gate has let it in and its body is still on the way.
      socket.write(
        `POST /graphql HTTP/1.1\r\nHost: cms\r\nAuthorization: Bearer ${bearer}\r\nContent-Type: application/json\r\n` +
          `Content-Length: ${query.length}\r\nConnection: close\r\n\r\n${query.slice(0, 1)}`
      );
      await arrived;
      for (const [path, method] of reads) {
        const { status, headers, body } = await call(path, { method, bearer });
        assert.equal(status, 503, path);
        assert.deepEqual([headers.get(NOT_STARTED), headers.get("retry-after")], ["1", "1"], path);
        assert.equal(headers.get("cache-control"), "no-store", path);
        const message = "Service temporarily unavailable";
        const expected = path === "/graphql" ? { errors: [{ message, extensions: { code: "BUSY" } }] } : { error: "BUSY" };
        assert.deepEqual(body, expected, path);
      }
      socket.write(query.slice(1));
      const held = (await socket.setEncoding("utf8").toArray()).join("");
      assert.match(held, /^HTTP\/1\.1 200 /);
      assert.doesNotMatch(held, /x-request-not-started/i);
    } finally {
      socket.destroy();
    }
    await assertAdmitted();
  });

  test("the storefront secret, webhooks, health check and admin panel keep their own answers", async () => {
    const publication = await call("/api/storefront/order-publications", { bearer: "refresh-secret", body: {} });
    assert.deepEqual([publication.status, publication.body], [400, { error: "INVALID_ORDER" }]);
    const carrier = await call("/api/order-tracking/webhook", { headers: { "x-np-key": "key" } });
    assert.deepEqual([carrier.status, carrier.body], [503, { error: "NOT_CONFIGURED" }]);
    const telegram = await call("/api/order-telegram/webhook", { headers: { "x-telegram-bot-api-secret-token": "key" } });
    assert.deepEqual([telegram.status, telegram.body], [503, { error: "NOT_CONFIGURED" }]);
    assert.equal((await call("/_health", { method: "GET" })).status, 204);
    const admin = await adminClient(app.strapi, app.url);
    assert.equal((await admin("GET", "/admin/users/me")).status, 200);
  });

  test("a body over the limit is refused even with the storefront secret", async () => {
    const large = await call("/api/storefront/order-publications", {
      bearer: "refresh-secret",
      body: { order: "x".repeat(300_000) },
    });
    assert.deepEqual([large.status, large.body], [413, { error: "PAYLOAD_TOO_LARGE" }]);
  });
});
