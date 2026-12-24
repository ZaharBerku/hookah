import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { after, before, describe, test } from "node:test";

import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { entryPrefix, failOpen, kindOf, normalise, readEntryMode } = require("../src/net/entry-guard.js");
const { createFailureLog, createRefusalCounter } = require("../src/net/request-gate.js");
const entryGuard = require("../src/middlewares/entry-guard.js");
const middlewaresConfig = require("../config/middlewares.js");

const MALFORMED = [
  "//", "//admin/login", "/%", "/admin/%", "/%00", "/a\\b", "/%5cx", "/..//x", "/a/../b", "/a/%2e%2e/b",
];

test("a path is compared in lower case without its trailing slash", () => {
  assert.deepEqual(normalise("/ADMIN/Login/"), { route: "/admin/login" });
  assert.deepEqual(normalise("/"), { route: "/" });
});

test("targets no route can serve are malformed", () => {
  assert.deepEqual(normalise(null), { malformed: 400 });
  assert.deepEqual(normalise("*"), { malformed: 400 });
  for (const target of [...MALFORMED, "/a\0b", "/a/..", "/a%2f..%2fb"]) {
    assert.deepEqual(normalise(target), { malformed: 404 }, target);
  }
  assert.deepEqual(normalise("/uploads/a..b.png"), { route: "/uploads/a..b.png" });
});

test("every request has one kind", () => {
  const on = { passOn: true, mcpOn: true };
  const cases = [
    ["GET", "/graphql", "gated"], ["POST", "/api/brands", "gated"], ["GET", "/api/order-telegram/webhook", "gated"],
    ["POST", "/api/order-telegram/webhook", "webhook"], ["POST", "/api/order-tracking/webhook", "webhook"],
    ["POST", "/mcp", "mcp"], ["GET", "/mcp", "mcp"], ["POST", "/mcp/x", "admin"],
    ["GET", "/_health", "public"], ["GET", "/", "public"], ["GET", "/favicon.ico", "public"], ["GET", "/robots.txt", "public"],
    ["HEAD", "/uploads/a.png", "public"], ["GET", "/uploads", "admin"], ["POST", "/upload", "admin"],
    ["GET", "/.well-known/openid-configuration", "public"], ["GET", "/.well-known/oauth-authorization-server", "public"],
    ["POST", "/register", "public"], ["GET", "/register", "admin"],
    ["GET", "/content-manager/preview/script", "public"], ["HEAD", "/content-manager/preview/script", "public"],
    ["POST", "/content-manager/preview/script", "admin"], ["HEAD", "/register", "admin"], ["GET", "/content-manager/init", "admin"],
    ["GET", "/admin-pass", "pass-page"], ["HEAD", "/admin-pass", "pass-page"], ["GET", "/admin-pass.js", "pass-script"],
    ["POST", "/admin-pass", "pass-exchange"], ["PUT", "/admin-pass", "admin"],
    ["GET", "/admin", "admin"], ["POST", "/admin/login", "admin"], ["GET", "/apiary", "admin"], ["GET", "/nothing", "admin"],
  ];
  for (const [method, route, kind] of cases) assert.equal(kindOf(method, route, on), kind, `${method} ${route}`);
  for (const [method, route] of [["GET", "/admin-pass"], ["GET", "/admin-pass.js"], ["POST", "/admin-pass"]]) {
    assert.equal(kindOf(method, route, { passOn: false, mcpOn: true }), "admin", `${method} ${route}`);
  }
  assert.equal(kindOf("POST", "/mcp", { passOn: true, mcpOn: false }), "admin");
});

test("refusals are grouped by a fixed set of prefixes", () => {
  assert.equal(entryPrefix("/admin/login"), "/admin");
  assert.equal(entryPrefix("/content-manager/init"), "/content-manager");
  assert.equal(entryPrefix("/mcp"), "/mcp");
  assert.equal(entryPrefix("/api/order-telegram/webhook"), "/api/order-telegram/webhook");
  assert.equal(entryPrefix("/anything/else"), "other");
  assert.equal(entryPrefix("/uploads/x"), "other");
  assert.equal(entryPrefix("/admin-pass"), "other");
  assert.equal(entryPrefix("/api/brands"), "other");
  assert.equal(entryPrefix(null), "other");
});

test("the counter groups by the prefix function it is given", () => {
  const refusals = createRefusalCounter({ prefix: entryPrefix });
  for (const route of ["/admin/login", "/admin", "/anything", "/else"]) refusals.add("no admin pass", route);
  assert.equal(refusals.take(), "4 requests: no admin pass /admin 2, no admin pass other 2");
});

test("the mode defaults to enforce", () => {
  assert.deepEqual(readEntryMode(undefined), { mode: "enforce", recognised: true });
  assert.deepEqual(readEntryMode("  "), { mode: "enforce", recognised: true });
  assert.deepEqual(readEntryMode(" LOG "), { mode: "log", recognised: true });
  assert.deepEqual(readEntryMode("off"), { mode: "off", recognised: true });
  assert.deepEqual(readEntryMode("of"), { mode: "enforce", recognised: false });
});

const restored = new WeakSet();

const withEnv = (t, values) => {
  const keys = ["ENTRY_GUARD_MODE", "REQUEST_GATE_MODE"];
  const previous = keys.map((key) => process.env[key]);
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, values);
  if (restored.has(t)) return;
  restored.add(t);
  t.after(() =>
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    })
  );
};

const createGuard = (t, env = {}) => {
  withEnv(t, env);
  const infos = [];
  const warnings = [];
  const errors = [];
  const strapi = {
    config: { get: (_key, fallback) => fallback },
    log: {
      info: (message) => infos.push(message),
      warn: (message) => warnings.push(message),
      error: (message) => errors.push(message),
    },
  };
  const middleware = entryGuard({}, { strapi });
  const run = async (ctx) => {
    let passed = 0;
    await middleware(ctx, async () => {
      passed++;
    });
    return passed;
  };
  const send = async (path, method = "GET") => {
    const ctx = {
      path,
      method,
      status: 200,
      sent: {},
      set(name, value) {
        this.sent[name.toLowerCase()] = value;
      },
    };
    return { ctx, passed: await run(ctx) };
  };
  return { infos, warnings, errors, run, send };
};

test("the environment is as it was after a test that builds two guards", async (t) => {
  withEnv(t, { ENTRY_GUARD_MODE: "log" });
  await t.test("two guards", (inner) => {
    createGuard(inner, { ENTRY_GUARD_MODE: "off" });
    createGuard(inner, { ENTRY_GUARD_MODE: "enforce" });
  });
  assert.equal(process.env.ENTRY_GUARD_MODE, "log");
});

describe("a check that fails", () => {
  const guarded = (check) => {
    const errors = [];
    const log = { error: (message) => errors.push(message) };
    return { errors, run: failOpen(check, createFailureLog({ log }, "The guard failed")) };
  };

  test("before it passes the request on, it lets the request through once and names only the error", async () => {
    const coded = Object.assign(new Error("lookup of a-secret failed"), { code: "53300" });
    for (const [error, name] of [[coded, "53300"], [new TypeError("cannot read a-secret"), "TypeError"]]) {
      const thrown = () => {
        throw error;
      };
      for (const check of [thrown, async () => thrown()]) {
        const { errors, run } = guarded(check);
        let passed = 0;
        assert.equal(await run({}, async () => `answer ${++passed}`, {}), "answer 1");
        assert.equal(passed, 1);
        assert.deepEqual(errors, [`The guard failed: ${name}`]);
      }
    }
  });

  test("an error from behind the check reaches the caller unchanged and the request runs once", async () => {
    const error = new Error("the handler failed");
    for (const fail of [() => Promise.reject(error), () => { throw error; }]) {
      const { errors, run } = guarded(async (_ctx, next) => next());
      let passed = 0;
      const next = () => {
        passed++;
        return fail();
      };
      await assert.rejects(run({}, next, {}), (caught) => caught === error);
      assert.equal(passed, 1);
      assert.deepEqual(errors, []);
    }
  });

  test("the context and the request reach the check, and its refusal passes nothing on", async () => {
    const ctx = {};
    const request = {};
    const { errors, run } = guarded((...given) => assert.deepEqual([given[0] === ctx, given[2] === request], [true, true]));
    await run(ctx, () => assert.fail("The refused request went on"), request);
    assert.deepEqual(errors, []);
  });
});

describe("the entry guard in front of the request gate", () => {
  test("it stands between the error handler and the request gate", () => {
    const names = middlewaresConfig.map((entry) => entry.name ?? entry);
    const start = names.indexOf("strapi::errors");
    assert.deepEqual(names.slice(start, start + 3), ["strapi::errors", "global::entry-guard", "global::request-gate"]);
  });

  test("enforce answers a malformed path itself, with an empty body and no error", async (t) => {
    const guard = createGuard(t);
    for (const [path, status] of [[null, 400], ...MALFORMED.map((target) => [target, 404])]) {
      const { ctx, passed } = await guard.send(path);
      assert.deepEqual([passed, ctx.status, ctx.body, ctx.sent], [0, status, "", { "cache-control": "no-store" }], String(path));
    }
    assert.deepEqual(guard.errors, []);
  });

  test("enforce passes every other request on untouched", async (t) => {
    const guard = createGuard(t);
    for (const [method, path] of [["GET", "/uploads/a.png"], ["POST", "/graphql"], ["GET", "/admin"], ["POST", "/mcp"]]) {
      const { ctx, passed } = await guard.send(path, method);
      assert.deepEqual([passed, ctx.status, ctx.body, ctx.sent], [1, 200, undefined, {}], path);
    }
  });

  for (const [mode, outcome, passes] of [["log", "would have refused", 1], ["enforce", "refused", 0]]) {
    for (const gateMode of ["off", "log", "enforce"]) {
      test(`"${mode}" sums up malformed paths once a minute with the request gate on "${gateMode}"`, async (t) => {
        t.mock.timers.enable({ apis: ["setTimeout"] });
        const guard = createGuard(t, { ENTRY_GUARD_MODE: mode, REQUEST_GATE_MODE: gateMode });
        const send = async (path) => assert.equal((await guard.send(path)).passed, passes);
        await send("//admin/login");
        t.mock.timers.tick(59_999);
        await send(null);
        assert.deepEqual(guard.warnings, []);
        t.mock.timers.tick(1);
        const line = (count) => `In the last minute the entry guard ${outcome} ${count} requests: malformed path other ${count}`;
        assert.deepEqual(guard.warnings, [line(2)]);
        t.mock.timers.tick(600_000);
        assert.equal(guard.warnings.length, 1);
        await send("/%");
        t.mock.timers.tick(60_000);
        assert.deepEqual(guard.warnings, [line(2), line(1)]);
        assert.deepEqual(guard.errors, []);
      });
    }
  }

  test("switched off, the guard passes everything on and counts nothing", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const guard = createGuard(t, { ENTRY_GUARD_MODE: "off" });
    for (const path of ["//", null, "/admin"]) assert.equal((await guard.send(path)).passed, 1);
    t.mock.timers.tick(60_000);
    assert.deepEqual([guard.warnings, guard.errors], [[], []]);
    assert.deepEqual(guard.infos, ["Entry guard mode: off, admin pass off"]);
  });

  test("the mode is logged at start-up, with a warning when its value is not recognised", (t) => {
    for (const [value, mode] of [["", "enforce"], ["enforce", "enforce"], [" LOG ", "log"]]) {
      const guard = createGuard(t, { ENTRY_GUARD_MODE: value });
      assert.deepEqual([guard.infos, guard.warnings], [[`Entry guard mode: ${mode}, admin pass off`], []]);
    }
    const guard = createGuard(t, { ENTRY_GUARD_MODE: "logg-abcdefghijklmnopqrstuvwxyz" });
    assert.deepEqual(guard.infos, ["Entry guard mode: enforce, admin pass off"]);
    assert.deepEqual(guard.warnings, [
      'ENTRY_GUARD_MODE "logg-abcdefghijklmno" is not recognised, the entry guard will enforce',
    ]);
  });

  test("a fault in the guard's own logic lets the request through and is logged once a minute without details", async (t) => {
    let now = 1_000_000;
    t.mock.method(Date, "now", () => now);
    for (const mode of ["enforce", "log"]) {
      const guard = createGuard(t, { ENTRY_GUARD_MODE: mode });
      const broken = {
        get path() {
          throw new TypeError("cannot read /secret-path");
        },
      };
      for (let index = 0; index < 3; index++) assert.equal(await guard.run(broken), 1);
      assert.deepEqual(guard.errors, ["The entry guard failed on a request it let through: TypeError"]);
      now += 61_000;
      assert.equal(await guard.run(broken), 1);
      assert.equal(guard.errors.length, 2);
    }
  });
});

describe("the entry guard in a running CMS", { skip: SKIP_REASON }, () => {
  let app;

  /** Sends the request target as it is, which fetch would rewrite. */
  const get = async (target) => {
    const socket = connect(new URL(app.url).port, "127.0.0.1");
    socket.write(`GET ${target} HTTP/1.1\r\nHost: cms\r\nConnection: close\r\n\r\n`);
    const [head, body] = (await socket.setEncoding("utf8").toArray()).join("").split("\r\n\r\n");
    return { status: Number(head.split(" ")[1]), head, body };
  };

  before(async () => {
    app = await startStrapi({
      name: "entry_guard",
      listen: true,
      env: { STOREFRONT_REVALIDATE_URL: "", ENTRY_GUARD_MODE: "", REQUEST_GATE_MODE: "" },
    });
  });

  after(() => app?.stop());

  test("malformed targets get an empty answer and no error line", async (t) => {
    const errors = t.mock.method(app.strapi.log, "error", () => {});
    for (const [target, status] of [["//", 404], ["/%00", 404], ["x://y", 400]]) {
      const answer = await get(target);
      assert.deepEqual([answer.status, answer.body], [status, ""], target);
      assert.match(answer.head, /^cache-control: no-store$/im, target);
    }
    assert.equal(errors.mock.callCount(), 0);
    assert.equal((await get("/_health")).status, 204);
  });
});
