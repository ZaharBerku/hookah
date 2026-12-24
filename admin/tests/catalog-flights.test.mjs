import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const catalogFlights = require("../src/middlewares/catalog-flights.js");
const { getRegistry } = require("../src/net/request-gate.js");

const fakeStrapi = (authenticate = () => assert.fail("The lane authenticated a known token")) => {
  const strapi = { config: { get: () => "" }, auth: { authenticate } };
  getRegistry(strapi).accept("shop");
  return strapi;
};
const bearer = (token) => (name) => (name === "authorization" && token ? `Bearer ${token}` : "");

test("requests other than revisioned storefront catalog reads pass straight through", async () => {
  const middleware = catalogFlights({}, { strapi: fakeStrapi() });
  const headers = (values) => ({ get: (name) => values[name] ?? "" });
  for (const ctx of [
    { path: "/graphql", method: "POST", query: {}, ...headers({ "x-catalog-revision": "1" }) },
    { path: "/graphql", method: "GET", query: { storefront: "catalog" }, ...headers({ "x-catalog-revision": "1" }) },
    { path: "/graphql", method: "POST", query: { storefront: "catalog" }, ...headers({}) },
    {
      path: "/graphql",
      method: "POST",
      query: { storefront: "catalog" },
      ...headers({ "x-catalog-revision": "1" }),
    },
  ]) {
    assert.equal(await middleware(ctx, async () => "next"), "next");
  }
});

test("state reads run two at a time, wait up to two seconds and are refused when thirty-two wait", { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const middleware = catalogFlights({}, { strapi: fakeStrapi() });
  const gate = Promise.withResolvers();
  let running = 0;
  const next = async () => {
    running++;
    await gate.promise;
  };
  const request = () => {
    const res = new EventEmitter();
    res.destroyed = false;
    const ctx = { path: "/api/storefront/catalog-state", method: "GET", query: {}, get: bearer("shop"), res, set() {} };
    return { ctx, done: middleware(ctx, next).then(() => ctx) };
  };
  const queued = Array.from({ length: 34 }, request);
  assert.equal((await request().done).status, 503);
  await new Promise(setImmediate);
  assert.equal(running, 2);
  t.mock.timers.tick(1999);
  await new Promise(setImmediate);
  assert.ok(queued.every(({ ctx }) => ctx.status === undefined));
  t.mock.timers.tick(1);
  gate.resolve();
  const answers = await Promise.all(queued.map(({ done }) => done));
  assert.equal(answers.filter(({ status }) => status === 503).length, 32);
});

test("state reads take their queue's wait and length from the environment", { timeout: 5000 }, async (t) => {
  const keys = ["STOREFRONT_STATE_QUEUE_WAIT_MS", "STOREFRONT_STATE_QUEUE_MAX_WAITING"];
  const previous = keys.map((key) => process.env[key]);
  process.env.STOREFRONT_STATE_QUEUE_WAIT_MS = "1000";
  process.env.STOREFRONT_STATE_QUEUE_MAX_WAITING = "16";
  t.after(() =>
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    })
  );
  const middleware = catalogFlights({}, { strapi: fakeStrapi() });
  let gate = Promise.withResolvers();
  let running = 0;
  let peak = 0;
  const next = async () => {
    running++;
    peak = Math.max(peak, running);
    await gate.promise;
    running--;
  };
  const request = () => {
    const res = new EventEmitter();
    res.destroyed = false;
    const ctx = {
      path: "/api/storefront/catalog-state",
      method: "GET",
      query: {},
      get: bearer("shop"),
      res,
      headers: {},
      set(name, value) {
        this.headers[name.toLowerCase()] = value;
      },
    };
    return { res, done: middleware(ctx, next).then(() => ctx) };
  };

  const slow = [request(), request(), request()];
  const timedOut = await slow[2].done;
  assert.equal(timedOut.status, 503);
  assert.deepEqual(timedOut.body, { error: "BUSY" });
  assert.equal(timedOut.headers["retry-after"], "1");
  gate.resolve();
  await Promise.all(slow.map(({ done }) => done));

  gate = Promise.withResolvers();
  peak = 0;
  const queued = Array.from({ length: 18 }, request);
  const refused = await request().done;
  assert.equal(refused.status, 503);
  await delay(20);
  assert.equal(running, 2);
  queued[5].res.destroyed = true;
  queued[5].res.emit("close");
  assert.equal((await queued[5].done).status, 503);
  gate.resolve();
  const answers = await Promise.all(queued.map(({ done }) => done));
  assert.equal(peak, 2);
  assert.equal(answers.filter(({ status }) => status === 503).length, 1);
});

test("a state read with an unknown token is authenticated before it takes a place in the queue", async () => {
  const hold = Promise.withResolvers();
  const calls = [];
  const strapi = fakeStrapi(async (ctx, next) => {
    assert.equal(ctx.state.route.info.type, "content-api");
    const token = ctx.get("authorization").split(" ")[1];
    calls.push(token);
    await hold.promise;
    if (token !== "new") return ctx.unauthorized();
    ctx.state.auth = { strategy: { name: "content-api-token" }, credentials: { id: 1 } };
    return next();
  });
  const middleware = catalogFlights({}, { strapi });
  const run = Promise.withResolvers();
  let passed = 0;
  const send = (token) => {
    const res = new EventEmitter();
    res.destroyed = false;
    const ctx = {
      path: "/api/storefront/catalog-state",
      method: "GET",
      query: {},
      state: {},
      get: bearer(token),
      res,
      set() {},
      unauthorized() {
        this.status = 401;
      },
    };
    return middleware(ctx, async () => {
      passed++;
      await run.promise;
    }).then(() => ctx);
  };
  const invalid = Array.from({ length: 40 }, () => send("random"));
  const unknown = send("new");
  await new Promise(setImmediate);
  const known = [send("shop"), send("shop")];
  await new Promise(setImmediate);
  assert.equal(passed, 2);
  assert.deepEqual(calls, ["random"]);

  hold.resolve();
  for (const done of invalid) assert.equal((await done).status, 401);
  assert.equal(passed, 2);
  run.resolve();
  await Promise.all([unknown, ...known]);
  assert.equal(passed, 3);
  assert.deepEqual(calls, ["random", "new"]);
  assert.equal(getRegistry(strapi).isKnown("new"), true);
  assert.equal(getRegistry(strapi).isKnown("random"), false);
});

const catalogPath = "/graphql?storefront=catalog";
const brandQuery = `
  query Brand($slug: String!) {
    brands: brands_connection(filters: { slug: { eq: $slug } }) {
      data { attributes { name } }
    }
  }
`;

describe("shared catalog reads at the Strapi source", { skip: SKIP_REASON }, () => {
  let app;
  let token;
  let otherToken;
  let gate = null;
  let entered = null;
  const executions = [];

  const read = (slug, { revision, authorization = token, signal } = {}) =>
    fetch(app.url + catalogPath, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorization}`,
        ...(revision && { "x-catalog-revision": revision }),
      },
      body: JSON.stringify({ query: brandQuery, variables: { slug } }),
      signal,
    }).then(async (response) => ({
      status: response.status,
      shared: response.headers.get("x-catalog-shared"),
      body: await response.text(),
    }));

  const held = async (count, run) => {
    const opened = Promise.withResolvers();
    gate = opened;
    entered = Promise.withResolvers();
    executions.length = 0;
    const pending = run();
    try {
      await entered.promise;
      await delay(150);
      assert.equal(executions.length, count);
    } finally {
      gate = null;
      opened.resolve();
    }
    return Promise.all(pending);
  };

  before(async () => {
    app = await startStrapi({ name: "catalog_flights", listen: true, env: { STOREFRONT_REVALIDATE_URL: "" } });
    await app.strapi.documents("api::brand.brand").create({
      data: { name: "Shared brand", slug: "shared" },
      status: "published",
    });
    const create = async (name) =>
      (
        await app.strapi.service("admin::api-token-content-api").create({
          name,
          type: "custom",
          lifespan: null,
          permissions: ["api::brand.brand.find"],
        })
      ).accessKey;
    token = await create("Flight reader");
    otherToken = await create("Second flight reader");
    app.strapi.db.lifecycles.subscribe({
      models: ["api::brand.brand"],
      async beforeFindMany() {
        if (!gate) return;
        executions.push(Date.now());
        entered.resolve();
        await gate.promise;
      },
    });
  });

  after(() => app?.stop());

  test("identical reads for one revision run once and both callers get the answer", async () => {
    const [first, second] = await held(1, () => [
      read("shared", { revision: "7:abc" }),
      delay(30).then(() => read("shared", { revision: "7:abc" })),
    ]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(second.body, first.body);
    assert.match(first.body, /Shared brand/);
    assert.deepEqual([first.shared, second.shared], [null, "1"]);
  });

  test("a new revision, another token or a read without a revision runs on its own", async () => {
    // The admission queue lets three reads run; the fourth starts when one of them finishes.
    const results = await held(3, () => [
      read("shared", { revision: "7:abc" }),
      delay(20).then(() => read("shared", { revision: "8:def" })),
      delay(40).then(() => read("shared", { revision: "7:abc", authorization: otherToken })),
      delay(60).then(() => read("shared")),
    ]);
    for (const result of results) {
      assert.equal(result.status, 200);
      assert.equal(result.shared, null);
      assert.match(result.body, /Shared brand/);
    }
  });

  test("a caller waiting on a disconnected read runs its own", async () => {
    gate = Promise.withResolvers();
    entered = Promise.withResolvers();
    executions.length = 0;
    const controller = new AbortController();
    const server = app.strapi.server.httpServer;
    const leader = read("shared", { revision: "9:ghi", signal: controller.signal });
    await entered.promise;
    const arrived = once(server, "request");
    const follower = read("shared", { revision: "9:ghi" });
    await arrived;
    await delay(50);
    controller.abort();
    await assert.rejects(leader, { name: "AbortError" });
    await delay(50);
    gate.resolve();
    gate = null;
    const answer = await follower;
    assert.equal(answer.status, 200);
    assert.equal(answer.shared, null);
    assert.match(answer.body, /Shared brand/);
    assert.equal(executions.length, 1);
  });
});
