import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { after, before, describe, test } from "node:test";
import { inspect } from "node:util";

import { SKIP_REASON, adminClient, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { classify, createCredentialRegistry, createRefusalCounter, getRegistry } = require("../src/net/request-gate.js");
const requestGate = require("../src/middlewares/request-gate.js");
const middlewaresConfig = require("../config/middlewares.js");

const MINUTE = 60_000;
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

  test("a credential stays usable for thirty minutes after its last acceptance", () => {
    let now = 1_000_000;
    const registry = createCredentialRegistry({ now: () => now });
    const start = now;
    registry.accept("shop-token");
    now = start + 5 * MINUTE - 1000;
    assert.equal(registry.isKnown("shop-token"), true);
    now = start + 29 * MINUTE;
    assert.equal(registry.isKnown("shop-token"), true);
    now = start + 30 * MINUTE + 1000;
    assert.equal(registry.isKnown("shop-token"), false);

    registry.accept("shop-token");
    now += 29 * MINUTE;
    registry.accept("shop-token");
    now += 29 * MINUTE;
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

const createGate = (t, { env = {}, valid = [], secret = "refresh-secret", authenticate } = {}) => {
  withEnv(t, env);
  const accepted = new Set(valid);
  const checks = [];
  const logs = [];
  const log = (message) => logs.push(message);
  const strapi = {
    config: { get: (key, fallback) => (key === "storefront.revalidateSecret" ? secret : fallback) },
    log: { warn: log, error: log },
    auth: {
      async authenticate(ctx, next) {
        assert.equal(ctx.state.route.info.type, "content-api");
        const token = ctx.request.header.authorization.split(" ")[1];
        checks.push(token);
        await authenticate?.(token);
        if (!accepted.has(token)) return ctx.unauthorized("Missing or invalid credentials");
        ctx.state.auth = { credentials: { id: 1 }, strategy: { name: "content-api-token" } };
        return next();
      },
    },
  };
  const middleware = requestGate({}, { strapi });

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
        if (accepted.has(token)) ctx.state.auth = { credentials: { id: 1 } };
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
  return { strapi, middleware, registry: getRegistry(strapi), accepted, checks, logs, send, leave };
};

const INVALID = "Missing or invalid credentials";

const assertRefused = (ctx, status, error) => {
  assert.equal(ctx.status, status);
  assert.deepEqual(ctx.body, { error });
  assert.equal(ctx.sent["cache-control"], "no-store");
  assert.equal(ctx.sent["retry-after"], status === 503 ? "1" : undefined);
};

describe("the gate in front of the CMS", { timeout: 10_000 }, () => {
  test("it stands right after the error handler", () => {
    const names = middlewaresConfig.map((entry) => entry.name ?? entry);
    assert.equal(names.indexOf("global::request-gate"), names.indexOf("strapi::errors") + 1);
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
    t.mock.timers.tick(4999);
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
    assert.equal(gate.registry.isKnown("new"), false);
  });

  test("an answer proves a token only when Strapi authenticated it and did not fail", async (t) => {
    let now = 0;
    t.mock.method(Date, "now", () => now);
    const gate = createGate(t, { valid: ["shop"] });
    gate.registry.accept("shop");
    now = 29 * MINUTE;
    await gate.send("/api/nowhere", { token: "shop", run: (ctx) => { ctx.status = 404; ctx.state.auth = undefined; } }).done;
    await gate.send("/graphql", { token: "shop", run: (ctx) => { ctx.status = 503; } }).done;
    now = 31 * MINUTE;
    assert.equal(gate.registry.isKnown("shop"), false);
    gate.registry.accept("shop");
    now += 29 * MINUTE;
    await gate.send("/graphql", { token: "shop" }).done;
    now += 29 * MINUTE;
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
    const gate = createGate(t, { env: { REQUEST_GATE_MAX_ACTIVE: "0" }, authenticate: () => hold.promise });
    const flood = Array.from({ length: 9 }, (_, index) => gate.send("/graphql", { token: `random-${index}` }));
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
    await Promise.all(flood.map(({ done }) => done));
  });

  test("log mode lets everything through at once and sums up what it would have refused", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const env = { REQUEST_GATE_MODE: "log", REQUEST_GATE_MAX_ACTIVE: "1", REQUEST_GATE_MAX_WAITING: "1" };
    const gate = createGate(t, { env, valid: ["shop-token"] });
    const hold = Promise.withResolvers();
    const run = () => hold.promise;
    const requests = [
      gate.send("/api/products", { run }),
      gate.send("/api/products", { run }),
      gate.send("/graphql", { headers: { "content-length": "300000" }, run }),
      gate.send("/graphql", { token: "random-token", run }),
      gate.send("/graphql", { token: "shop-token", run }),
      gate.send("/graphql", { token: "shop-token", run }),
      gate.send("/graphql", { token: "shop-token", run }),
    ];
    assert.ok(requests.every(({ passed }) => passed === 1));
    await flush();
    hold.resolve();
    for (const { done } of requests) assert.equal((await done).status, 200);
    for (const request of requests) gate.leave(request);
    await flush();
    assert.deepEqual(gate.logs, []);
    t.mock.timers.tick(60_000);
    assert.equal(gate.logs.length, 1);
    assert.match(gate.logs[0], /would have refused 5 requests/);
    assert.match(gate.logs[0], /no credentials \/api\/products 2/);
    assert.match(gate.logs[0], /body too large \/graphql 1/);
    assert.match(gate.logs[0], /invalid credentials \/graphql 1/);
    assert.match(gate.logs[0], /queue full \/graphql 1/);
    assert.doesNotMatch(gate.logs[0], /token/);
    t.mock.timers.tick(600_000);
    assert.equal(gate.logs.length, 1);

    const later = gate.send("/graphql", { token: "shop-token" });
    assert.equal((await later.done).status, 200);
    await flush();
    t.mock.timers.tick(60_000);
    assert.equal(gate.logs.length, 1);
  });

  test("switched off, the gate checks nothing", async (t) => {
    const gate = createGate(t, { env: { REQUEST_GATE_MODE: "off" } });
    const request = gate.send("/graphql", { headers: { "content-length": "999999999" } });
    assert.equal((await request.done).status, 200);
    assert.equal(request.passed, 1);
  });

  test("a failure inside the gate lets the request through and is logged once a minute without details", async (t) => {
    let now = 1_000_000;
    t.mock.method(Date, "now", () => now);
    const gate = createGate(t, {
      valid: ["shop"],
      authenticate: () => {
        throw new Error("lookup of random-token failed");
      },
    });
    const broken = { path: "/graphql", res: new EventEmitter(), get headers() { throw new TypeError("no headers"); } };
    let passed = 0;
    await gate.middleware(broken, async () => { passed++; });
    assert.equal(passed, 1);
    for (let index = 0; index < 12; index++) {
      assert.equal((await gate.send("/graphql", { token: "random-token" }).done).status, 200);
    }
    assert.equal(gate.logs.length, 1);
    now += 61_000;
    await gate.send("/graphql", { token: "random-token" }).done;
    assert.equal(gate.logs.length, 2);
    assert.doesNotMatch(gate.logs.join(), /random-token/);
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
    (body?.error?.name ?? body?.error) === error &&
    headers.get("cache-control") === "no-store";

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
      },
    });
    const created = await app.strapi.service("admin::api-token-content-api").create({
      name: "Gate shop",
      type: "custom",
      lifespan: null,
      permissions: ["api::brand.brand.find", "api::product.product.find"],
    });
    token = created.accessKey;
    tokenId = created.id;
  });

  after(() => app?.stop());

  test("no credentials and an invalid token are refused on GraphQL and on the content API", async () => {
    for (const path of ["/graphql", "/graphql?storefront=catalog", "/api/brands", "/api/nowhere", "/GraphQL/"]) {
      const method = path.startsWith("/api") ? "GET" : "POST";
      assert.ok(refused(await call(path, { method }), "UNAUTHORIZED"), path);
      assert.ok(refused(await call(path, { method, bearer: "random" }), "UnauthorizedError"), path);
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
    assert.ok(refused(await call("/graphql", { bearer: token }), "UnauthorizedError"));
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
