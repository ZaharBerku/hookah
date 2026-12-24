import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { join } from "node:path";
import { Readable } from "node:stream";
import { after, before, describe, test } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import { runInNewContext } from "node:vm";

import { createGuard, withEnv } from "./support/entry-guard.mjs";
import { APP_DIR, SKIP_REASON, adminClient, createTestImage, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const strapiRequire = createRequire(require.resolve("@strapi/strapi/package.json"));
const fse = createRequire(strapiRequire.resolve("@strapi/admin/package.json"))("fs-extra");
const { entryPrefix, failOpen, kindOf, normalise, readEntryMode } = require("../src/net/entry-guard.js");
const { PASS_COOKIE, PASS_HEADER, PASS_LIFETIME_MS, createAdminPass, passPage, passScript } = require("../src/net/admin-pass.js");
const { WEBHOOK_HEADERS, createFailureLog, createRefusalCounter } = require("../src/net/request-gate.js");
const { secretMatches, webhookVerdict } = require("../src/net/webhook-secrets.js");
const { registerOrderTelegramRoutes } = require("../src/order-telegram/webhook.js");
const { registerOrderTrackingRoutes } = require("../src/order-tracking/webhook.js");
const middlewaresConfig = require("../config/middlewares.js");

const DAY = 86_400_000;
const SECRET = "s".repeat(40);
const OTHER_SECRET = "t".repeat(40);
const JSON_TYPE = "application/json";
const TELEGRAM_WEBHOOK = "/api/order-telegram/webhook";
const TELEGRAM_HEADER = "x-telegram-bot-api-secret-token";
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

const KINDS = [
  ["GET", "/graphql", "gated"], ["POST", "/api/brands", "gated"], ["GET", "/api/order-telegram/webhook", "gated"],
  ["POST", "/api/order-telegram/webhook", "webhook"], ["POST", "/api/order-tracking/webhook", "webhook"],
  ["POST", "/mcp", "mcp"], ["GET", "/mcp", "mcp"], ["POST", "/mcp/x", "admin"],
  ["GET", "/_health", "public"], ["GET", "/", "public"], ["GET", "/favicon.ico", "public"], ["GET", "/robots.txt", "public"],
  ["HEAD", "/uploads/a.png", "public"], ["GET", "/uploads", "admin"], ["POST", "/upload", "admin"],
  ["GET", "/.well-known/openid-configuration", "public"], ["GET", "/.well-known/oauth-authorization-server", "public"],
  ["OPTIONS", "/_health", "public"], ["POST", "/_health", "method-not-allowed"], ["PUT", "/", "method-not-allowed"],
  ["PATCH", "/favicon.ico", "method-not-allowed"], ["DELETE", "/robots.txt", "method-not-allowed"],
  ["POST", "/uploads/a.png", "method-not-allowed"], ["PROPFIND", "/uploads/a.png", "method-not-allowed"],
  ["POST", "/.well-known/openid-configuration", "method-not-allowed"],
  ["POST", "/.well-known/oauth-authorization-server", "method-not-allowed"],
  ["POST", "/register", "oauth-register"], ["GET", "/register", "admin"], ["PUT", "/register", "admin"],
  ["GET", "/content-manager/preview/script", "public"], ["HEAD", "/content-manager/preview/script", "public"],
  ["POST", "/content-manager/preview/script", "admin"], ["HEAD", "/register", "admin"], ["GET", "/content-manager/init", "admin"],
  ["GET", "/admin-pass", "pass-page"], ["HEAD", "/admin-pass", "pass-page"], ["GET", "/admin-pass.js", "pass-script"],
  ["POST", "/admin-pass", "pass-exchange"], ["PUT", "/admin-pass", "admin"],
  ["GET", "/admin", "admin"], ["POST", "/admin/login", "admin"], ["GET", "/apiary", "admin"], ["GET", "/nothing", "admin"],
];

test("every request has one kind", () => {
  const on = { passOn: true, mcpOn: true };
  for (const [method, route, kind] of KINDS) assert.equal(kindOf(method, route, on), kind, `${method} ${route}`);
  for (const [method, route] of [["GET", "/admin-pass"], ["GET", "/admin-pass.js"], ["POST", "/admin-pass"]]) {
    assert.equal(kindOf(method, route, { passOn: false, mcpOn: true }), "admin", `${method} ${route}`);
  }
  for (const route of ["/mcp", "/register"]) assert.equal(kindOf("POST", route, { passOn: true, mcpOn: false }), "admin", route);
  assert.equal(kindOf("POST", "/_health", { passOn: false, mcpOn: false }), "method-not-allowed");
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

describe("the admin pass", () => {
  const NOT_VALID = { valid: false, renew: false };

  test("a secret outside its format switches the pass off", () => {
    for (const secret of [undefined, "", "short", "x".repeat(31), "x".repeat(129), "has space ".repeat(4), "ключ".repeat(10), `${SECRET}\n${SECRET}`]) {
      const pass = createAdminPass({ secret });
      assert.equal(pass.on, false);
      assert.equal(pass.matchesSecret(secret), false);
      assert.deepEqual(pass.read(`${PASS_COOKIE}=${createAdminPass({ secret: SECRET }).issue()}`), NOT_VALID);
    }
    for (const secret of [SECRET, "x".repeat(32), "aZ09_-".repeat(20), "x".repeat(128)]) assert.equal(createAdminPass({ secret }).on, true);
  });

  test("whitespace around the secret is not part of it", () => {
    const cookie = `${PASS_COOKIE}=${createAdminPass({ secret: SECRET }).issue()}`;
    for (const secret of [`${SECRET}\n`, ` ${SECRET}\r\n`]) {
      const pass = createAdminPass({ secret });
      assert.deepEqual([pass.on, pass.matchesSecret(SECRET), pass.matchesSecret(secret)], [true, true, false]);
      assert.deepEqual(pass.read(cookie), { valid: true, renew: false });
    }
  });

  test("a cookie is good for 180 days and asks to be renewed after 30", () => {
    let now = Date.UTC(2027, 0, 1);
    const pass = createAdminPass({ secret: SECRET, now: () => now });
    const cookie = `admin_pass=${pass.issue()}`;
    assert.deepEqual(pass.read(cookie), { valid: true, renew: false });
    now += 30 * DAY;
    assert.deepEqual(pass.read(cookie), { valid: true, renew: false });
    now += DAY;
    assert.deepEqual(pass.read(`other=1; ${cookie}; x=y`), { valid: true, renew: true });
    now += 149 * DAY;
    assert.deepEqual(pass.read(cookie), { valid: true, renew: true });
    now += 1000;
    assert.deepEqual(pass.read(cookie), NOT_VALID);
  });

  test("a cookie from the future is good only within a minute of clock drift", () => {
    let now = Date.UTC(2027, 0, 1);
    const pass = createAdminPass({ secret: SECRET, now: () => now });
    const cookie = `admin_pass=${pass.issue()}`;
    now -= 60_000;
    assert.deepEqual(pass.read(cookie), { valid: true, renew: false });
    now -= 1000;
    assert.deepEqual(pass.read(cookie), NOT_VALID);
  });

  test("a cookie of another secret, a changed one and a shapeless one are not valid", () => {
    const pass = createAdminPass({ secret: SECRET });
    const other = createAdminPass({ secret: OTHER_SECRET }).issue();
    const own = pass.issue();
    const [version, issued, mac] = own.split(".");
    const changed = mac.slice(0, -1) + (mac.endsWith("A") ? "E" : "A");
    const cases = [
      other, `${version}.${Number(issued) - 1}.${mac}`, `${version}.${issued}.${changed}`, `${own}.x`, `${version}.${issued}.`,
      `v1.${"9".repeat(400)}.${mac}`, "v1", "", "v2.1.x", "a".repeat(100_000),
    ];
    for (const value of cases) assert.deepEqual(pass.read(`admin_pass=${value}`), NOT_VALID, value.slice(0, 80));
    assert.deepEqual(pass.read(undefined), NOT_VALID);
    assert.deepEqual(pass.read(`not_admin_pass=${own}`), NOT_VALID);
    assert.deepEqual(pass.read(`admin_pass=junk; admin_pass=${own}`), { valid: true, renew: false });
  });

  test("only the first eight pass cookies of a request are looked at", () => {
    const pass = createAdminPass({ secret: SECRET });
    const own = `admin_pass=${pass.issue()}`;
    const forged = `admin_pass=${createAdminPass({ secret: OTHER_SECRET }).issue()}; a=b; `;
    assert.deepEqual(pass.read(forged.repeat(7) + own), { valid: true, renew: false });
    for (const count of [8, 220]) assert.deepEqual(pass.read(forged.repeat(count) + own), NOT_VALID);
  });

  test("the header is the secret itself", () => {
    const pass = createAdminPass({ secret: SECRET });
    assert.equal(pass.matchesSecret(SECRET), true);
    for (const value of [undefined, "", `${SECRET}x`, SECRET.slice(1), ["a", "b"], [SECRET]]) assert.equal(pass.matchesSecret(value), false);
  });
});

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

  test("an error of the check after the request was answered reaches the caller and runs nothing again", async () => {
    const error = new Error("the check failed late");
    const { errors, run } = guarded(async (_ctx, next) => {
      await next();
      throw error;
    });
    let passed = 0;
    await assert.rejects(run({}, async () => passed++, {}), (caught) => caught === error);
    assert.equal(passed, 1);
    assert.deepEqual(errors, []);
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
    test(`"${mode}" opens public paths for reading only, with the admin pass on or off`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const paths = [
        "/", "/_health", "/FAVICON.ICO/", "/robots.txt", "/uploads/a.png",
        "/.well-known/oauth-authorization-server", "/.well-known/openid-configuration",
      ];
      for (const secret of ["", SECRET]) {
        const guard = createGuard(t, { ENTRY_GUARD_MODE: mode, ADMIN_PASS_SECRET: secret });
        const untouched = [1, 200, undefined, {}];
        const refused = [0, 405, "", { allow: "GET, HEAD, OPTIONS", "cache-control": "no-store" }];
        for (const path of paths) {
          for (const method of ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]) {
            const { ctx, passed } = await guard.send(path, method, { headers: { [PASS_HEADER]: secret } });
            const expected = passes || ["GET", "HEAD", "OPTIONS"].includes(method) ? untouched : refused;
            assert.deepEqual([passed, ctx.status, ctx.body, ctx.sent], expected, `${method} ${path}`);
          }
        }
        t.mock.timers.tick(60_000);
        assert.deepEqual(guard.warnings, [`In the last minute the entry guard ${outcome} 28 requests: method not allowed other 28`]);
        assert.deepEqual(guard.errors, []);
      }
    });

    test(`"${mode}" ${passes ? "passes on" : "answers"} an OAuth registration and never counts it`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      for (const secret of ["", SECRET]) {
        const guard = createGuard(
          t, { ENTRY_GUARD_MODE: mode, ADMIN_PASS_SECRET: secret }, { config: { "server.mcp.enabled": true } }
        );
        const { ctx, passed } = await guard.send("/register", "POST");
        const answer = [0, 404, { error: "not_found", error_description: "OAuth is not supported" }, { "content-type": JSON_TYPE }];
        assert.deepEqual([passed, ctx.status, ctx.body, ctx.sent], passes ? [1, 200, undefined, {}] : answer);
        t.mock.timers.tick(60_000);
        assert.deepEqual([guard.warnings, guard.errors], [[], []]);
      }
    });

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
    for (const path of ["/_health", "/register"]) assert.equal((await guard.send(path, "POST")).passed, 1);
    t.mock.timers.tick(60_000);
    assert.deepEqual([guard.warnings, guard.errors], [[], []]);
    assert.deepEqual(guard.infos, ["Entry guard mode: off"]);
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

describe("the admin pass in the entry guard", () => {
  const PAGE_ACCEPT = "text/html,application/xhtml+xml,*/*;q=0.8";
  const PAGE_TYPE = "text/html; charset=utf-8";
  const PAGE_CSP =
    "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";
  const GUARD_HEADERS = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
  const forbidden = (message) => ({ data: null, error: { status: 403, name: "ForbiddenError", message, details: {} } });
  const NO_PASS = forbidden("Open your access link to use the admin panel");
  const createPassGuard = (t, mode = "enforce", env = {}) =>
    createGuard(t, { ENTRY_GUARD_MODE: mode, ADMIN_PASS_SECRET: SECRET, ...env });
  const cookieOf = (days, secret = SECRET) =>
    `${PASS_COOKIE}=${createAdminPass({ secret, now: () => Date.now() - days * DAY }).issue()}`;

  test("enforce refuses a request without the pass before its body is read", async (t) => {
    const guard = createPassGuard(t);
    for (const [method, path] of [
      ["POST", "/admin/login"], ["POST", "/admin/forgot-password"], ["GET", "/admin/init"], ["GET", "/content-manager/init"],
      ["POST", "/upload"], ["GET", "/nothing"], ["POST", "/ADMIN/Login/"], ["OPTIONS", "/admin/login"], ["PUT", "/admin-pass"],
    ]) {
      const { ctx, passed, cookies } = await guard.send(path, method, { headers: { accept: "application/json" } });
      assert.deepEqual([passed, ctx.status, ctx.body, ctx.sent, cookies], [0, 403, NO_PASS, GUARD_HEADERS, []], path);
    }
    const form = await guard.send("/admin/login", "POST", { headers: { accept: PAGE_ACCEPT } });
    assert.deepEqual([form.passed, form.ctx.status, form.ctx.body], [0, 403, NO_PASS]);
    assert.deepEqual(guard.errors, []);
  });

  test("a page navigation without the pass gets the pass page at the asked address", async (t) => {
    const guard = createPassGuard(t);
    for (const method of ["GET", "HEAD"]) {
      const path = "/admin/content-manager/collection-types/api::order.order/5";
      const { ctx, passed, cookies } = await guard.send(path, method, { headers: { accept: PAGE_ACCEPT } });
      assert.deepEqual([passed, ctx.status, ctx.body, cookies], [0, 403, passPage(), []], method);
      assert.deepEqual(ctx.sent, { ...GUARD_HEADERS, "content-type": PAGE_TYPE, "content-security-policy": PAGE_CSP }, method);
    }
  });

  test("the header or a cookie from the exchange opens every admin path", async (t) => {
    const guard = createPassGuard(t);
    const exchanged = await guard.send("/admin-pass", "POST", { headers: { [PASS_HEADER]: SECRET } });
    const cookie = exchanged.cookies[0].split(";")[0];
    for (const headers of [{ [PASS_HEADER]: SECRET }, { cookie: `a=b; ${cookie}` }]) {
      for (const [method, path] of [["POST", "/admin/login"], ["GET", "/admin"], ["POST", "/upload"], ["GET", "/nothing"]]) {
        const { ctx, passed, cookies } = await guard.send(path, method, { headers: { accept: PAGE_ACCEPT, ...headers } });
        assert.deepEqual([passed, ctx.status, ctx.body, ctx.sent, cookies], [1, 200, undefined, {}, []], path);
      }
    }
  });

  for (const [mode, expiredAnswer] of [["log", [1, 200, []]], ["enforce", [0, 403, []]]]) {
    test(`"${mode}" gives a navigation with a cookie older than 30 days a fresh one`, async (t) => {
      const guard = createPassGuard(t, mode);
      const open = (days, accept, method = "GET") =>
        guard.send("/admin", method, { headers: { accept, cookie: cookieOf(days) } });
      const renewed = await open(31, PAGE_ACCEPT);
      assert.deepEqual([renewed.passed, renewed.cookies.length], [1, 1]);
      const [value] = renewed.cookies[0].split(";");
      assert.deepEqual(createAdminPass({ secret: SECRET }).read(value), { valid: true, renew: false });
      for (const [days, accept, method] of [[29, PAGE_ACCEPT], [31, "application/json"], [31, undefined], [31, PAGE_ACCEPT, "POST"]]) {
        const { passed, cookies } = await open(days, accept, method);
        assert.deepEqual([passed, cookies], [1, []], `${days} ${accept} ${method}`);
      }
      const expired = await open(181, PAGE_ACCEPT);
      assert.deepEqual([expired.passed, expired.ctx.status, expired.cookies], expiredAnswer);
    });
  }

  for (const mode of ["log", "enforce"]) {
    test(`"${mode}" exchanges the secret for a cookie`, async (t) => {
      const guard = createPassGuard(t, mode);
      for (const secure of [false, true]) {
        const { ctx, passed, cookies } = await guard.send("/admin-pass", "POST", { headers: { [PASS_HEADER]: SECRET }, secure });
        assert.deepEqual([passed, ctx.status, ctx.body, ctx.sent], [0, 204, undefined, GUARD_HEADERS]);
        assert.equal(cookies.length, 1);
        const [value, ...attributes] = cookies[0].split("; ");
        assert.deepEqual(createAdminPass({ secret: SECRET }).read(value), { valid: true, renew: false });
        const expires = attributes.find((attribute) => attribute.startsWith("expires="));
        assert.ok(Math.abs(Date.parse(expires.slice(8)) - Date.now() - PASS_LIFETIME_MS) < 5000, expires);
        const rest = attributes.filter((attribute) => attribute !== expires).sort();
        assert.deepEqual(rest, ["httponly", "path=/", "samesite=lax", ...(secure ? ["secure"] : [])]);
      }
      for (const value of [OTHER_SECRET, "", undefined, [SECRET, SECRET]]) {
        const { ctx, passed, cookies } = await guard.send("/admin-pass", "POST", { headers: { [PASS_HEADER]: value } });
        assert.deepEqual([passed, ctx.status, ctx.body, ctx.sent, cookies], [0, 403, forbidden("The access code did not fit"), GUARD_HEADERS, []]);
      }
    });

    test(`"${mode}" serves the pass page and its script to anyone`, async (t) => {
      const guard = createPassGuard(t, mode);
      for (const method of ["GET", "HEAD"]) {
        const page = await guard.send("/admin-pass", method);
        assert.deepEqual([page.passed, page.ctx.status, page.ctx.body], [0, 200, passPage()]);
        assert.deepEqual(page.ctx.sent, { ...GUARD_HEADERS, "content-type": PAGE_TYPE, "content-security-policy": PAGE_CSP });
        const script = await guard.send("/admin-pass.js", method);
        assert.deepEqual([script.passed, script.ctx.status, script.ctx.body], [0, 200, passScript()]);
        assert.deepEqual(script.ctx.sent, { ...GUARD_HEADERS, "content-type": "text/javascript; charset=utf-8" });
      }
    });
  }

  test("the page runs only its own script and its field has no name to be sent under", () => {
    const page = passPage();
    assert.deepEqual(page.match(/<script[^>]*>[^<]*<\/script>/g), ['<script src="/admin-pass.js" defer></script>']);
    assert.doesNotMatch(page, /\son\w+=|https?:|<link|<img|url\(/);
    const [input] = page.match(/<input[^>]*>/g);
    assert.match(input, /type="password"/);
    assert.match(input, /autocomplete="off"/);
    assert.doesNotMatch(input, /\sname=/);
    for (const text of [
      "<title>Доступ до адмінки</title>", "<h1>Доступ до адмінки</h1>", "Код доступу", "Увійти", "Код не підійшов.",
      "Відкрийте своє посилання доступу в цьому браузері або вставте код нижче.",
    ]) assert.ok(page.includes(text), text);
  });

  test("public and gated paths need no pass", async (t) => {
    const guard = createPassGuard(t);
    const open = KINDS.filter(([, , kind]) => kind === "public" || kind === "gated");
    const bound = ["/content-manager/preview/script", "/api/order-telegram/webhook"];
    for (const [ownMethod, path] of open) {
      const methods = bound.includes(path) ? [ownMethod] : [ownMethod, "HEAD", "OPTIONS"];
      for (const method of methods) {
        const { ctx, passed, cookies } = await guard.send(path, method, { headers: { accept: PAGE_ACCEPT } });
        assert.deepEqual([passed, ctx.status, ctx.body, ctx.sent, cookies], [1, 200, undefined, {}, []], `${method} ${path}`);
      }
    }
  });

  for (const [mode, outcome, passes] of [["log", "would have refused", 1], ["enforce", "refused", 0]]) {
    test(`"${mode}" sums up requests without the pass and tells signed-in callers apart`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const guard = createPassGuard(t, mode);
      const send = async (path, method, headers, expected = passes) =>
        assert.equal((await guard.send(path, method, { headers })).passed, expected, path);
      await send("/admin/login", "POST", {});
      await send("/admin", "GET", { cookie: "theme=dark", authorization: "Basic abc" });
      await send("/upload", "POST", { cookie: "strapi_admin_refresh=x" });
      await send("/content-manager/init", "GET", { authorization: "Bearer x" });
      await send("/admin", "GET", { cookie: cookieOf(0) }, 1);
      await send("/admin", "GET", { [PASS_HEADER]: SECRET }, 1);
      t.mock.timers.tick(60_000);
      assert.deepEqual(guard.warnings, [
        `In the last minute the entry guard ${outcome} 4 requests: no admin pass /admin 2, ` +
          "no admin pass, signed-in caller /upload 1, no admin pass, signed-in caller /content-manager 1",
      ]);
      assert.deepEqual(guard.errors, []);
    });
  }

  test("log answers nothing on an admin path and gives a cookie only to renew one", async (t) => {
    const guard = createPassGuard(t, "log");
    for (const [cookie, given] of [[undefined, 0], [cookieOf(31), 1], [cookieOf(31, OTHER_SECRET), 0]]) {
      const { ctx, passed, cookies } = await guard.send("/admin", "GET", { headers: { accept: PAGE_ACCEPT, cookie } });
      assert.deepEqual([passed, ctx.status, ctx.body, ctx.sent, cookies.length], [1, 200, undefined, {}, given]);
    }
  });

  test("without a fitting secret the pass is off and nothing is refused or counted", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const secret of ["", "x".repeat(10)]) {
      for (const environment of ["production", "test"]) {
        const guard = createPassGuard(t, "enforce", { ADMIN_PASS_SECRET: secret, NODE_ENV: environment });
        for (const [method, path] of [["POST", "/admin/login"], ["GET", "/admin-pass"], ["GET", "/admin-pass.js"], ["POST", "/admin-pass"]]) {
          const { ctx, passed } = await guard.send(path, method, { headers: { [PASS_HEADER]: secret, accept: PAGE_ACCEPT } });
          assert.deepEqual([passed, ctx.status, ctx.sent], [1, 200, {}], path);
        }
        t.mock.timers.tick(60_000);
        assert.deepEqual(guard.infos, ["Entry guard mode: enforce, admin pass off"]);
        const warning = "ADMIN_PASS_SECRET is not set or does not fit its format, the admin panel is not behind a pass";
        assert.deepEqual(guard.warnings, environment === "production" ? [warning] : []);
      }
    }
  });

  test("the start-up line says the pass is on, and a guard switched off warns of nothing", async (t) => {
    const on = createPassGuard(t, "log", { NODE_ENV: "production" });
    assert.deepEqual([on.infos, on.warnings], [["Entry guard mode: log, admin pass on"], []]);
    const pasted = createPassGuard(t, "enforce", { ADMIN_PASS_SECRET: `${SECRET}\n`, NODE_ENV: "production" });
    assert.deepEqual([pasted.infos, pasted.warnings], [["Entry guard mode: enforce, admin pass on"], []]);
    const off = createPassGuard(t, "off", { ADMIN_PASS_SECRET: "", NODE_ENV: "production" });
    assert.deepEqual([off.infos, off.warnings], [["Entry guard mode: off"], []]);
    const switchedOff = createPassGuard(t, "off");
    assert.deepEqual([switchedOff.infos, switchedOff.warnings], [["Entry guard mode: off"], []]);
    for (const [method, path] of [["POST", "/admin/login"], ["GET", "/admin-pass"]]) {
      assert.equal((await switchedOff.send(path, method)).passed, 1, path);
    }
  });

  test("a huge, repeated or misshapen cookie counts as no pass and is left alone", async (t) => {
    const guard = createPassGuard(t);
    const shapeless = ["", "v1", "v1..", "%%%", "v1.1.x"].map((value) => `${PASS_COOKIE}=${value}`).join("; ");
    for (const cookie of [`${PASS_COOKIE}=${"a".repeat(200 * 1024)}`, "a=b; ".repeat(40 * 1024), shapeless, cookieOf(0, OTHER_SECRET)]) {
      const fetched = await guard.send("/admin/users/me", "GET", { headers: { cookie, authorization: "Bearer session" } });
      assert.deepEqual([fetched.passed, fetched.ctx.status, fetched.ctx.body, fetched.cookies], [0, 403, NO_PASS, []]);
      const page = await guard.send("/admin", "GET", { headers: { cookie, accept: PAGE_ACCEPT } });
      assert.deepEqual([page.passed, page.ctx.status, page.ctx.body, page.cookies], [0, 403, passPage(), []]);
    }
    assert.deepEqual(guard.errors, []);
  });

  test("a fault in the check lets the request through once, an error behind it goes on up", async (t) => {
    for (const mode of ["enforce", "log"]) {
      const guard = createPassGuard(t, mode);
      const broken = { path: "/admin", method: "GET", get headers() { throw new TypeError(`cannot read ${SECRET}`); } };
      assert.equal(await guard.run(broken), 1);
      assert.deepEqual(guard.errors, ["The entry guard failed on a request it let through: TypeError"]);
      const error = new Error("the handler failed");
      const failing = { path: "/admin", method: "GET", headers: { [PASS_HEADER]: SECRET } };
      let calls = 0;
      const next = async () => {
        calls++;
        throw error;
      };
      await assert.rejects(guard.middleware(failing, next), (caught) => caught === error);
      assert.deepEqual([calls, guard.errors.length], [1, 1]);
    }
  });

  test("the secret is in no log line and no answer", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const seen = [passPage(), passScript()];
    for (const mode of ["enforce", "log", "off"]) {
      const guard = createPassGuard(t, mode);
      for (const [method, path] of [["POST", "/admin-pass"], ["GET", "/admin-pass"], ["GET", "/admin-pass.js"], ["POST", "/admin/login"], ["GET", "/admin"]]) {
        for (const headers of [{ [PASS_HEADER]: SECRET }, { [PASS_HEADER]: `${SECRET}x` }, { cookie: `${PASS_COOKIE}=${SECRET}`, accept: PAGE_ACCEPT }]) {
          const { ctx, cookies } = await guard.send(path, method, { headers });
          seen.push(ctx.body, ctx.sent, cookies);
        }
      }
      await guard.run({ path: "/admin", method: "GET", get headers() { throw new Error(SECRET); } });
      t.mock.timers.tick(60_000);
      seen.push(guard.infos, guard.warnings, guard.errors);
    }
    const unfit = createPassGuard(t, "enforce", { ADMIN_PASS_SECRET: `${SECRET}!`, NODE_ENV: "production" });
    assert.equal(unfit.warnings.length, 1);
    seen.push(unfit.infos, unfit.warnings);
    assert.equal(JSON.stringify(seen).includes(SECRET), false);
  });
});

describe("the webhook secret in the entry guard", () => {
  const TRACKING_WEBHOOK = "/api/order-tracking/webhook";
  const TRACKING_HEADER = "x-np-key";
  const TRACKING_SECRET = "testSecret123456".repeat(2);
  const TELEGRAM_CONFIG = {
    "order-telegram.botToken": "123456:test-token",
    "order-telegram.webhookSecret": " tg-secret ",
    "order-telegram.channelId": "-1001000000001",
    "order-telegram.groupId": "-1001000000002",
    "order-telegram.publicUrl": "https://admin.example.test",
  };
  const TRACKING = { mode: "live", verified: true, apiKey: "test-key", webhookSecret: TRACKING_SECRET };
  const CONFIG = { ...TELEGRAM_CONFIG, "order-tracking": TRACKING };
  const REQUESTS = [
    [TELEGRAM_WEBHOOK, TELEGRAM_HEADER, "tg-secret"],
    [TRACKING_WEBHOOK, TRACKING_HEADER, TRACKING_SECRET],
  ];
  const verdictOf = (config, route, headers) =>
    webhookVerdict({ config: { get: (key, fallback) => config[key] ?? fallback } }, route, headers);
  const createWebhookGuard = (t, mode, config = CONFIG) => createGuard(t, { ENTRY_GUARD_MODE: mode }, { config });

  test("a secret matches only itself, byte for byte", () => {
    assert.equal(secretMatches("tg-secret", "tg-secret"), true);
    for (const received of ["tg-secret-longer", "tg", "", "tg-secreT", " tg-secret", undefined, null, 7, ["tg-secret"], ["a", "b"]]) {
      assert.equal(secretMatches(received, "tg-secret"), false, JSON.stringify(received));
    }
    for (const received of ["", "x", undefined]) assert.equal(secretMatches(received, ""), false, JSON.stringify(received));
  });

  test("Telegram's header is compared as it came with the trimmed setting", () => {
    const verdict = (value, config = CONFIG) => verdictOf(config, TELEGRAM_WEBHOOK, { [TELEGRAM_HEADER]: value });
    assert.equal(verdict("tg-secret"), "match");
    for (const value of ["tg-secret ", " tg-secret ", "x", "", "tg-secret, tg-secret", ["tg-secret", "tg-secret"], undefined]) {
      assert.equal(verdict(value), "mismatch", JSON.stringify(value));
    }
    assert.equal(verdictOf(CONFIG, TELEGRAM_WEBHOOK, {}), "mismatch");
    assert.equal(verdictOf(CONFIG, TELEGRAM_WEBHOOK, { [TRACKING_HEADER]: "tg-secret" }), "mismatch");
    for (const key of Object.keys(TELEGRAM_CONFIG)) {
      for (const missing of ["", " "]) assert.equal(verdict("tg-secret", { ...CONFIG, [key]: missing }), "unconfigured", key);
    }
  });

  test("Nova Post's header is compared while its notifications are on", () => {
    const verdict = (value, tracking, publicUrl = "https://admin.example.test") =>
      verdictOf(
        { "order-tracking": { ...TRACKING, ...tracking }, "order-telegram.publicUrl": publicUrl },
        TRACKING_WEBHOOK,
        { [TRACKING_HEADER]: value }
      );
    assert.equal(verdict(TRACKING_SECRET), "match");
    assert.equal(verdict(TRACKING_SECRET, { webhookSecret: ` ${TRACKING_SECRET}\n` }), "match");
    for (const value of [`${TRACKING_SECRET} `, "x".repeat(32), "x", undefined]) assert.equal(verdict(value), "mismatch", value);
    const short = TRACKING_SECRET.slice(1);
    for (const tracking of [{ mode: "dry-run" }, { mode: "off" }, { verified: false }, { apiKey: "" }]) {
      assert.equal(verdict(TRACKING_SECRET, tracking), "unconfigured", JSON.stringify(tracking));
    }
    assert.equal(verdict(short, { webhookSecret: short }), "unconfigured");
    for (const publicUrl of ["", "http://admin.example.test", "https://"]) {
      assert.equal(verdict(TRACKING_SECRET, {}, publicUrl), "unconfigured", publicUrl);
    }
  });

  test("enforce answers a wrong or missing secret itself, before the body is read", async (t) => {
    const guard = createWebhookGuard(t, "enforce");
    for (const [route, header] of REQUESTS) {
      for (const [path, headers] of [[route, { [header]: "x" }], [route, {}], [`${route.toUpperCase()}/`, { [header]: "x" }]]) {
        const { ctx, passed } = await guard.send(path, "POST", { headers });
        const answer = [passed, ctx.status, ctx.body, ctx.sent];
        assert.deepEqual(answer, [0, 401, { error: "UNAUTHORIZED" }, { "cache-control": "no-store" }], path);
      }
    }
    assert.deepEqual(guard.errors, []);
  });

  for (const mode of ["enforce", "log"]) {
    test(`"${mode}" passes on a right secret, and any secret while none is configured`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      for (const [config, wrong] of [[CONFIG, false], [{}, true]]) {
        const guard = createWebhookGuard(t, mode, config);
        for (const [route, header, secret] of REQUESTS) {
          for (const headers of [{ [header]: secret }, ...(wrong ? [{ [header]: "x" }, {}] : [])]) {
            const { ctx, passed } = await guard.send(route, "POST", { headers });
            assert.deepEqual([passed, ctx.status, ctx.body, ctx.sent], [1, 200, undefined, {}], route);
          }
          assert.equal((await guard.send(route, "GET", { headers: { [header]: "x" } })).passed, 1);
        }
        t.mock.timers.tick(60_000);
        assert.deepEqual([guard.warnings, guard.errors], [[], []]);
      }
    });
  }

  for (const [mode, outcome, passes] of [["log", "would have refused", 1], ["enforce", "refused", 0]]) {
    test(`"${mode}" sums up wrong secrets by webhook`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const guard = createWebhookGuard(t, mode);
      for (const [route, headers] of [
        [TELEGRAM_WEBHOOK, { [TELEGRAM_HEADER]: "x" }], [TRACKING_WEBHOOK, { [TRACKING_HEADER]: "x" }], [TRACKING_WEBHOOK, {}],
      ]) {
        assert.equal((await guard.send(route, "POST", { headers })).passed, passes);
      }
      t.mock.timers.tick(60_000);
      assert.deepEqual(guard.warnings, [
        `In the last minute the entry guard ${outcome} 3 requests: ` +
          "wrong webhook secret /api/order-telegram/webhook 1, wrong webhook secret /api/order-tracking/webhook 2",
      ]);
    });
  }

  /** The handler of a webhook on `config`, asked with one header; `verdictOf` reads the same two. */
  const answerOf = async (config, route, headers) => {
    const registered = [];
    const strapi = {
      config: { get: (key, fallback) => config[key] ?? fallback },
      server: { routes: ({ routes }) => registered.push(...routes) },
      orderTelegramHandler: { handle: async () => {} },
    };
    registerOrderTelegramRoutes(strapi);
    registerOrderTrackingRoutes(strapi);
    const { handler } = registered.find(({ path }) => `/api${path}` === route);
    const ctx = {
      status: 200,
      sent: {},
      request: { body: {} },
      get: (name) => headers[name] ?? "",
      set(name, value) {
        this.sent[name.toLowerCase()] = value;
      },
    };
    await handler(ctx);
    return { status: ctx.status, body: ctx.body, sent: ctx.sent };
  };

  test("the guard and each handler judge a request by the same header, settings and comparison", async () => {
    const answers = {
      match: { status: 200, body: { ok: true } },
      mismatch: { status: 401, body: { error: "UNAUTHORIZED" } },
      unconfigured: { status: 503, body: { error: "NOT_CONFIGURED" } },
    };
    assert.deepEqual(REQUESTS.map(([route, header]) => [route, header]).sort(), [...WEBHOOK_HEADERS].sort());
    for (const [route, header, secret] of REQUESTS) {
      const wrong = ["x", "", `${secret} `, `${secret.slice(1)}x`].map((value) => ({ [header]: value }));
      for (const [config, headers, verdict] of [
        [CONFIG, { [header]: secret }, "match"],
        ...[...wrong, {}, { "x-another-key": secret }].map((given) => [CONFIG, given, "mismatch"]),
        ...[{ [header]: secret }, { [header]: "" }, {}].map((given) => [{}, given, "unconfigured"]),
      ]) {
        const label = `${route} ${JSON.stringify(headers)}`;
        assert.equal(verdictOf(config, route, headers), verdict, label);
        assert.deepEqual(await answerOf(config, route, headers), { ...answers[verdict], sent: { "cache-control": "no-store" } }, label);
      }
    }
  });

  test("settings that cannot be read leave the decision to the handler", async (t) => {
    const broken = { get "order-telegram.botToken"() { throw new TypeError("cannot read tg-secret"); } };
    for (const mode of ["enforce", "log"]) {
      const guard = createWebhookGuard(t, mode, broken);
      const { ctx, passed } = await guard.send(TELEGRAM_WEBHOOK, "POST", { headers: { [TELEGRAM_HEADER]: "x" } });
      assert.deepEqual([passed, ctx.status, ctx.sent], [1, 200, {}]);
      assert.deepEqual(guard.errors, ["The entry guard failed on a request it let through: TypeError"]);
    }
  });
});

describe("the script of the pass page", () => {
  /** Runs the script on a page at `address`; `status` is what the exchange answers, null for a lost connection. */
  const open = async (address, { status = 204 } = {}) => {
    const { pathname, search, hash } = new URL(address, "https://cms.example");
    const page = { requests: [], sentFrom: [], opened: [], printed: [], field: { value: "" }, failure: { hidden: true } };
    let submit;
    let changeHash;
    const form = {
      addEventListener(name, listener) {
        assert.equal(name, "submit");
        submit = listener;
      },
    };
    const window = {
      addEventListener(name, listener) {
        assert.equal(name, "hashchange");
        changeHash = listener;
      },
    };
    const location = { pathname, search, hash, replace: (target) => page.opened.push(target) };
    const history = {
      replaceState(state, title, target) {
        const next = new URL(target, "https://cms.example");
        assert.deepEqual([state, title, next.pathname, next.search], [null, "", pathname, search]);
        location.hash = next.hash;
      },
    };
    page.address = () => location.pathname + location.search + location.hash;
    const elements = { form, "#code": page.field, "#failure": page.failure };
    const print = (...parts) => page.printed.push(...parts);
    runInNewContext(passScript(), {
      window,
      location,
      history,
      document: { querySelector: (selector) => elements[selector] ?? assert.fail(`The page has no ${selector}`) },
      console: { log: print, info: print, warn: print, error: print, debug: print },
      fetch: async (...request) => {
        page.requests.push(request);
        page.sentFrom.push(page.address());
        if (status === null) throw new TypeError("Failed to fetch");
        return { status };
      },
    });
    await settled();
    page.follow = async (fragment) => {
      location.hash = fragment;
      changeHash();
      await settled();
    };
    page.paste = async (text) => {
      let prevented = false;
      page.field.value = text;
      submit({ preventDefault: () => (prevented = true) });
      assert.equal(prevented, true);
      await settled();
    };
    return page;
  };
  const sent = (page) => page.requests.map(([, { headers }]) => ({ ...headers }));

  test("whatever form the code is pasted in, the bare secret is sent", async () => {
    const encoded = encodeURIComponent(SECRET).replace("s", "%73");
    for (const text of [
      SECRET, `https://cms.example/admin-pass#${SECRET}`, `  \n${SECRET} \r\n`, ` https://cms.example/admin-pass#${SECRET}\n`,
      encoded, `https://cms.example/admin-pass#${encoded}`, `#%20${SECRET}%0A`,
    ]) {
      const page = await open("/admin-pass");
      assert.deepEqual([page.requests.length, page.failure.hidden], [0, true]);
      await page.paste(text);
      assert.deepEqual(sent(page), [{ [PASS_HEADER]: SECRET }], JSON.stringify(text));
      const [[address, { method, credentials, body }]] = page.requests;
      assert.deepEqual([address, method, credentials, body], ["/admin-pass", "POST", "same-origin", undefined]);
      assert.deepEqual(page.opened, ["/admin"]);
    }
  });

  test("text that is not percent-encoded is sent as it is", async () => {
    const page = await open("/admin-pass", { status: 403 });
    await page.paste("100%");
    assert.deepEqual(sent(page), [{ [PASS_HEADER]: "100%" }]);
  });

  test("the code in the address is exchanged at once, and the asked page opens", async () => {
    for (const [address, target] of [
      ["/admin-pass", "/admin"], ["/admin-pass/", "/admin"], ["/Admin-Pass", "/admin"],
      ["/admin/content-manager/x?y=1", "/admin/content-manager/x?y=1"], ["/admin", "/admin"],
    ]) {
      const page = await open(`${address}#%73${SECRET.slice(1)}`);
      assert.deepEqual(sent(page), [{ [PASS_HEADER]: SECRET }], address);
      assert.deepEqual([page.opened, page.failure.hidden], [[target], true], address);
    }
  });

  test("without a code in the address the page waits and opens nothing", async () => {
    const page = await open("/admin/content-manager/x?y=1");
    assert.deepEqual([page.requests, page.opened, page.failure.hidden], [[], [], true]);
    await page.paste(SECRET);
    assert.deepEqual(page.opened, ["/admin/content-manager/x?y=1"]);
  });

  test("a link entered in the tab that already shows the page is exchanged at once", async () => {
    for (const [address, target] of [["/admin-pass", "/admin"], ["/admin/content-manager/x?y=1", "/admin/content-manager/x?y=1"]]) {
      const page = await open(address);
      await page.follow(`#%73${SECRET.slice(1)}`);
      assert.deepEqual([sent(page), page.opened, page.failure.hidden], [[{ [PASS_HEADER]: SECRET }], [target], true], address);
    }
  });

  test("a fragment that cannot be a code is neither sent nor commented on", async () => {
    const page = await open("/admin/content-manager/x#section-2", { status: 403 });
    for (const fragment of ["#section-3", "", "#", `#${"x".repeat(31)}`, `#${"x".repeat(129)}`, `#${SECRET}!`, "#%"]) await page.follow(fragment);
    assert.deepEqual([page.requests, page.opened, page.failure.hidden], [[], [], true]);
    await page.follow(`#${SECRET}`);
    assert.deepEqual([sent(page), page.opened, page.failure.hidden], [[{ [PASS_HEADER]: SECRET }], [], false]);
  });

  test("a code in the address is gone from it before the exchange, whatever the exchange answers", async () => {
    for (const address of ["/admin-pass", "/admin/content-manager/x?y=1"]) {
      for (const status of [204, 403, null]) {
        const page = await open(`${address}#${SECRET}`, { status });
        assert.deepEqual([page.sentFrom, page.address()], [[address], address], String(status));
        await page.follow(`#${SECRET}`);
        assert.deepEqual([page.sentFrom, page.address()], [[address, address], address], String(status));
      }
      const other = await open(`${address}#section-2`);
      assert.equal(other.address(), `${address}#section-2`);
    }
  });

  test("a short code typed into the field is sent and shows the failure line", async () => {
    const page = await open("/admin-pass", { status: 403 });
    await page.paste("section-2");
    assert.deepEqual([sent(page), page.opened, page.failure.hidden], [[{ [PASS_HEADER]: "section-2" }], [], false]);
  });

  test("a code that does not fit, or an exchange that fails, shows the failure line and opens nothing", async () => {
    for (const status of [403, 200, 503, null]) {
      const page = await open(`/admin-pass#${SECRET}`, { status });
      assert.deepEqual([page.requests.length, page.opened, page.failure.hidden], [1, [], false], String(status));
      await page.paste(SECRET);
      assert.deepEqual([page.requests.length, page.opened, page.failure.hidden], [2, [], false], String(status));
      assert.deepEqual([page.printed, Object.keys(page.failure)], [[], ["hidden"]]);
    }
  });
});

describe("the entry guard in a running CMS", { skip: SKIP_REASON }, () => {
  const EMAIL = "owner@example.com";
  const PASSWORD = "Test-password-1";
  const HTML = { accept: "text/html" };
  const PASS = { [PASS_HEADER]: SECRET };
  const NO_PASS = {
    data: null,
    error: { status: 403, name: "ForbiddenError", message: "Open your access link to use the admin panel", details: {} },
  };
  let app;

  const send = async (path, { method = "GET", headers = {}, body } = {}) => {
    const response = await fetch(app.url + path, { method, headers, body, redirect: "manual" });
    const text = await response.text();
    const isJson = response.headers.get("content-type")?.includes("json");
    return { status: response.status, headers: response.headers, body: isJson ? JSON.parse(text) : text };
  };
  const login = (password, headers) =>
    send("/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ email: EMAIL, password }),
    });
  /** The SQL that runs while `ask` waits for its answer. */
  const queriesOf = async (ask) => {
    const queries = [];
    const record = ({ sql }) => queries.push(sql);
    app.strapi.db.connection.on("query", record);
    try {
      await ask();
    } finally {
      app.strapi.db.connection.off("query", record);
    }
    return queries;
  };

  /** Sends a request's head as it is, which fetch would rewrite, and never the body the head may declare. */
  const sendHead = async (requestLine, ...headers) => {
    const socket = connect({ port: new URL(app.url).port, host: "127.0.0.1", signal: AbortSignal.timeout(5000) });
    socket.write([`${requestLine} HTTP/1.1`, "Host: cms", "Connection: close", ...headers, "", ""].join("\r\n"));
    const [head, body] = (await socket.setEncoding("utf8").toArray()).join("").split("\r\n\r\n");
    return { status: Number(head.split(" ")[1]), head, body };
  };
  const get = (target) => sendHead(`GET ${target}`);

  before(async () => {
    app = await startStrapi({
      name: "entry_guard",
      listen: true,
      env: { STOREFRONT_REVALIDATE_URL: "", ENTRY_GUARD_MODE: "", REQUEST_GATE_MODE: "", ADMIN_PASS_SECRET: SECRET },
    });
    const { id } = await app.strapi.service("admin::role").getSuperAdmin();
    await app.strapi
      .service("admin::user")
      .create({ email: EMAIL, firstname: "Test", lastname: "Owner", password: PASSWORD, isActive: true, roles: [id] });
  });

  after(() => app?.stop());

  test("malformed targets get an empty answer and no error line", async (t) => {
    const errors = t.mock.method(app.strapi.log, "error", () => {});
    for (const [target, status] of [["//", 404], ["/%00", 404], ["x://y", 400], ["http://x//admin", 404]]) {
      const answer = await get(target);
      assert.deepEqual([answer.status, answer.body], [status, ""], target);
      assert.match(answer.head, /^cache-control: no-store$/im, target);
    }
    assert.equal(errors.mock.callCount(), 0);
    assert.equal((await get("/_health")).status, 204);
  });

  test("a target that names a host is judged by its path", async () => {
    const { status, body } = await sendHead("POST http://x/admin/login");
    assert.deepEqual([status, JSON.parse(body)], [403, NO_PASS]);
    assert.equal((await get("http://x/_health")).status, 204);
  });

  test("a login without the pass is refused before its body arrives and runs no query", async () => {
    const queries = await queriesOf(async () => {
      const { status, headers, body } = await login("Wrong-password-1");
      assert.deepEqual([status, body, headers.get("cache-control")], [403, NO_PASS, "no-store"]);
    });
    assert.deepEqual(queries, []);
    const socket = connect(new URL(app.url).port, "127.0.0.1");
    const answered = new Promise((resolve, reject) => socket.once("data", resolve).once("error", reject));
    socket.write("POST /admin/login HTTP/1.1\r\nHost: cms\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{");
    assert.match(String(await answered), /^HTTP\/1\.1 403 /);
    socket.destroy();

    let wrong;
    const reached = await queriesOf(async () => (wrong = await login("Wrong-password-1", PASS)));
    assert.deepEqual([wrong.status, wrong.body.error.message], [400, "Invalid credentials"]);
    assert.notEqual(reached.length, 0);
  });

  test("a client that sends the pass signs in, reads its user and uploads a large file", async () => {
    const admin = await adminClient(app.strapi, app.url, { pass: SECRET });
    assert.equal((await admin("GET", "/admin/users/me")).status, 200);

    const { provider } = app.strapi.plugin("upload");
    const original = { ...provider };
    Object.assign(provider, {
      checkFileSize: async () => {},
      uploadStream: async (file) => {
        for await (const _chunk of file.stream);
        file.url = `/test/${file.hash}${file.ext}`;
      },
    });
    try {
      const image = await sharp(randomBytes(320 * 320 * 3), { raw: { width: 320, height: 320, channels: 3 } }).png().toBuffer();
      assert.ok(image.length > 300_000);
      const { body } = await login(PASSWORD, PASS);
      const session = { authorization: `Bearer ${body.data.token}` };
      const upload = (headers) => {
        const form = new FormData();
        form.append("files", new Blob([image], { type: "image/png" }), "noise.png");
        return send("/upload", { method: "POST", headers, body: form });
      };
      const accepted = await upload({ ...session, ...PASS });
      assert.deepEqual([accepted.status, accepted.body[0]?.name], [201, "noise.webp"]);
      const refused = await upload(session);
      assert.deepEqual([refused.status, refused.body], [403, NO_PASS]);
    } finally {
      Object.assign(provider, original);
    }
  });

  test("the cookie from the exchange opens the panel", async (t) => {
    const exchanged = await send("/admin-pass", { method: "POST", headers: PASS });
    assert.equal(exchanged.status, 204);
    const [cookie, ...others] = exchanged.headers.getSetCookie().map((line) => line.split(";")[0]);
    assert.deepEqual([createAdminPass({ secret: SECRET }).read(cookie).valid, others], [true, []]);

    // The panel is not built for the tests, so its page comes from memory.
    const read = fse.createReadStream;
    t.mock.method(fse, "createReadStream", (path, ...rest) =>
      path.endsWith("index.html") ? Readable.from(["<!doctype html><title>Panel</title>"]) : read(path, ...rest)
    );
    const panel = await send("/admin", { headers: { cookie, ...HTML } });
    assert.deepEqual([panel.status, panel.body], [200, "<!doctype html><title>Panel</title>"]);
    assert.match(panel.headers.get("content-type"), /^text\/html/);
    assert.equal((await send("/admin/init", { headers: { cookie } })).status, 200);
  });

  test("the pass page and its script are sent with their own headers", async () => {
    const page = await send("/admin-pass", { headers: HTML });
    assert.deepEqual([page.status, page.body], [200, passPage()]);
    assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
    assert.match(page.headers.get("content-security-policy"), /^default-src 'none'; script-src 'self'; /);
    const script = await send("/admin-pass.js");
    assert.deepEqual([script.status, script.body], [200, passScript()]);
    assert.equal(script.headers.get("content-type"), "text/javascript; charset=utf-8");
  });

  test("once the secret has changed, an open tab is refused with a message and a reload shows the pass page", async () => {
    const { body } = await login(PASSWORD, PASS);
    const session = { authorization: `Bearer ${body.data.token}` };
    assert.equal((await send("/admin/users/me", { headers: { ...session, ...PASS } })).status, 200);
    const cookie = `${PASS_COOKIE}=${createAdminPass({ secret: OTHER_SECRET }).issue()}`;
    const fetched = await send("/admin/users/me", { headers: { ...session, cookie } });
    assert.deepEqual([fetched.status, fetched.body], [403, NO_PASS]);
    const reloaded = await send("/admin", { headers: { cookie, ...HTML } });
    assert.deepEqual([reloaded.status, reloaded.body, reloaded.headers.get("location")], [403, passPage(), null]);
    assert.deepEqual([...fetched.headers.getSetCookie(), ...reloaded.headers.getSetCookie()], []);
  });

  test("a webhook with a wrong secret is refused before its body arrives, one with the right secret is handled", async (t) => {
    const { config } = app.strapi;
    const previous = config.get("order-telegram");
    const handled = [];
    t.after(() => {
      config.set("order-telegram", previous);
      delete app.strapi.orderTelegramHandler;
    });
    // Set after start-up: a CMS that starts with these settings registers its webhook with Telegram.
    config.set("order-telegram", {
      botToken: "123456:test-token",
      webhookSecret: " tg-secret ",
      channelId: "-1001000000001",
      groupId: "-1001000000002",
      publicUrl: "https://admin.example.test",
    });
    app.strapi.orderTelegramHandler = { handle: async (update) => void handled.push(update) };

    const refused = await sendHead(
      `POST ${TELEGRAM_WEBHOOK}`, `${TELEGRAM_HEADER}: x`, "Content-Type: application/json", `Content-Length: ${200 * 1024}`
    );
    assert.deepEqual([refused.status, refused.body], [401, '{"error":"UNAUTHORIZED"}']);
    assert.match(refused.head, /^cache-control: no-store$/im);
    assert.deepEqual(handled, []);

    const update = { update_id: 1 };
    const accepted = await send(TELEGRAM_WEBHOOK, {
      method: "POST",
      headers: { "content-type": "application/json", [TELEGRAM_HEADER]: "tg-secret" },
      body: JSON.stringify(update),
    });
    assert.deepEqual([accepted.status, accepted.body, handled], [200, { ok: true }, [update]]);
  });

  test("public paths, the storefront's and the content API answer without the pass", async () => {
    const image = await createTestImage(app.strapi, `entry-guard-${randomBytes(4).toString("hex")}.png`);
    const file = join(APP_DIR, "public", image.url);
    writeFileSync(file, "png");
    try {
      const answers = {};
      for (const [method, path] of [
        ["GET", "/_health"], ["HEAD", "/_health"], ["OPTIONS", "/_health"],
        ["GET", image.url], ["HEAD", image.url], ["OPTIONS", image.url],
        ["GET", "/robots.txt"], ["GET", "/favicon.ico"], ["GET", "/"], ["GET", "/content-manager/preview/script"],
        ["POST", "/graphql"], ["OPTIONS", "/graphql"], ["GET", "/api/brands"], ["POST", "/register"],
        ["GET", "/.well-known/openid-configuration"], ["GET", "/.well-known/oauth-authorization-server"],
      ]) {
        const { status, headers } = await send(path, { method, headers: HTML });
        answers[`${method} ${path.replace(image.url, "/uploads/x.png")}`] = status === 302 ? headers.get("location") : status;
      }
      assert.deepEqual(answers, {
        "GET /_health": 204, "HEAD /_health": 204, "OPTIONS /_health": 204,
        "GET /uploads/x.png": 200, "HEAD /uploads/x.png": 200, "OPTIONS /uploads/x.png": 200,
        "GET /robots.txt": 200, "GET /favicon.ico": 200, "GET /": "/admin", "GET /content-manager/preview/script": 200,
        "POST /graphql": 401, "OPTIONS /graphql": 401, "GET /api/brands": 401, "POST /register": 403,
        "GET /.well-known/openid-configuration": 404, "GET /.well-known/oauth-authorization-server": 404,
      });
    } finally {
      rmSync(file, { force: true });
    }
  });
});
