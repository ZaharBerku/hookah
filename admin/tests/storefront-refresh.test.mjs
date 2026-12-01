import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { CANCELLED, PROCESSING, createOrderFixtures } from "./order-fixtures.mjs";
import { adminClient, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  ERRORS,
  refreshStorefront,
  refreshStorefrontCoalesced,
} = require("../src/storefront/refresh.js");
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
    const entry = {
      method: request.method,
      path: request.url,
      authorization: request.headers.authorization,
    };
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

  test("a storefront without its secret answers 503", async () => {
    stub.status(503);
    const result = await refreshStorefront(configured());
    assert.deepEqual(result, { ok: false, status: 503, error: ERRORS.storefrontNotConfigured });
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

  test("sequential calls each reach the storefront", async () => {
    const strapi = configured();
    await refreshStorefrontCoalesced(strapi);
    await refreshStorefrontCoalesced(strapi);
    assert.equal(stub.requests.length, 2);
  });

  test("a burst runs the current refresh plus one that starts after it", async () => {
    const strapi = configured();
    const timeline = [];
    stub.onRequest(async () => {
      timeline.push(["start", stub.requests.length]);
      await sleep(80);
      timeline.push(["end", stub.requests.length]);
    });
    const first = refreshStorefrontCoalesced(strapi);
    await sleep(10);
    const burst = Array.from({ length: 5 }, () => refreshStorefrontCoalesced(strapi));
    const results = await Promise.all([first, ...burst]);
    assert.equal(stub.requests.length, 2);
    assert.deepEqual(timeline, [
      ["start", 1],
      ["end", 1],
      ["start", 2],
      ["end", 2],
    ]);
    for (const result of results) {
      assert.deepEqual(result, { ok: true, status: 200, revalidatedAt: "2026-12-01T10:00:00.000Z" });
    }
    assert.ok(burst.every((promise) => promise === burst[0]));

    await refreshStorefrontCoalesced(strapi);
    assert.equal(stub.requests.length, 3);
  });

  test("a call made during the follow-up refresh gets another one after it", async () => {
    const strapi = configured();
    stub.onRequest(() => sleep(60));
    const first = refreshStorefrontCoalesced(strapi);
    await sleep(10);
    const second = refreshStorefrontCoalesced(strapi);
    await first;
    await sleep(10);
    const third = refreshStorefrontCoalesced(strapi);
    assert.notEqual(third, second);
    await Promise.all([second, third]);
    assert.equal(stub.requests.length, 3);
  });

  test("a failing refresh in flight does not block the follow-up", async () => {
    const strapi = configured();
    let calls = 0;
    stub.onRequest(() => sleep(50));
    stub.respondWith((_request, response) => {
      calls += 1;
      response.writeHead(calls === 1 ? 500 : 200, { "content-type": "application/json" });
      response.end(JSON.stringify({ revalidatedAt: "2026-12-01T11:00:00.000Z" }));
    });
    const first = refreshStorefrontCoalesced(strapi);
    await sleep(10);
    const second = refreshStorefrontCoalesced(strapi);
    assert.deepEqual(await first, { ok: false, status: 500, error: ERRORS.badStatus });
    assert.deepEqual(await second, {
      ok: true,
      status: 200,
      revalidatedAt: "2026-12-01T11:00:00.000Z",
    });
    assert.equal(stub.requests.length, 2);
  });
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
  beforeEach(() => stub.reset());
  afterEach(() => strapi.db.settleTransactionHooks());
  after(async () => {
    await app?.stop();
    await stub?.close();
  });

  const settled = async () => {
    assert.equal(await strapi.db.settleTransactionHooks(5000), true);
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
        assert.ok([404, 405].includes((await post(path)).status), path);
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

    test("refreshes the storefront for a super admin", async () => {
      const { status, body } = await admin("POST", "/storefront/refresh");
      assert.equal(status, 200);
      assert.deepEqual(body, {
        data: { ok: true, status: 200, revalidatedAt: "2026-12-01T10:00:00.000Z" },
      });
      assert.deepEqual(stub.requests, [
        { method: "POST", path: "/api/revalidate", authorization: `Bearer ${SECRET}` },
      ]);
    });

    test("reports a storefront failure in the body, not as an admin 401", async () => {
      stub.status(401);
      const { status, body } = await admin("POST", "/storefront/refresh");
      assert.equal(status, 200);
      assert.deepEqual(body, { data: { ok: false, status: 401, error: ERRORS.unauthorized } });
    });
  });

  const captureWarnings = () => {
    const warnings = [];
    const warn = strapi.log.warn;
    strapi.log.warn = (...args) => warnings.push(args.join(" "));
    return { warnings, restore: () => (strapi.log.warn = warn) };
  };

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
      const order = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
      await settled();
      assert.equal(stub.requests.length, 1);
      assert.deepEqual(seen, [{ id: order.id, reserved: true, stock: [1, 1, 1, 1] }]);
    });

    test("no refresh when a create fails, reserves nothing or is rolled back", async () => {
      const coal = await f.catalog.coal();
      const key = `key-${randomUUID()}`;
      await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }], { idempotencyKey: key });
      await settled();
      stub.reset();
      const orders = await f.orderCount();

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

      await f.updateOrder(order, { orderStatus: CANCELLED });
      await settled();
      assert.equal(stub.requests.length, 1);
      assert.deepEqual(seen, [{ status: CANCELLED, stock: [2, 2, 2, 2] }]);

      await f.updateOrder(order, { orderStatus: CANCELLED });
      await f.updateOrder(order, { address: "New address" });
      await settled();
      assert.equal(stub.requests.length, 1);

      await f.updateOrder(order, { orderStatus: PROCESSING });
      await settled();
      assert.equal(stub.requests.length, 2);
      assert.deepEqual(seen[1], { status: PROCESSING, stock: [1, 1, 1, 1] });
    });

    test("no refresh when the change is rolled back", async () => {
      const { coal, order } = await orderOf(2);
      await f.updateOrder(order, { orderStatus: CANCELLED });
      await settled();
      stub.reset();

      const other = await f.createOrder([{ compositeId: coal.compositeId, quantity: 1 }]);
      await settled();
      stub.reset();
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
});
