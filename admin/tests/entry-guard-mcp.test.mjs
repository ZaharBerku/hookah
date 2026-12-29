import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { after, before, describe, test } from "node:test";
import { setImmediate as settled } from "node:timers/promises";

import { createGuard } from "./support/entry-guard.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { UnauthorizedError } = require("@strapi/utils").errors;
const { PASS_COOKIE, PASS_HEADER, createAdminPass } = require("../src/net/admin-pass.js");
const { getMcpTokens } = require("../src/net/mcp-tokens.js");

const HOUR = 3_600_000;
const SECRET = "s".repeat(40);
const TOKEN = "real-token";
const JSON_TYPE = "application/json";
const rpcError = (message) => ({ jsonrpc: "2.0", error: { code: -32000, message }, id: null });
const UNAUTHORIZED = rpcError("Authentication required");
const UNAVAILABLE = rpcError("Service temporarily unavailable");
const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });
const answering = (status) => ({
  handle: async (ctx) => {
    ctx.status = status;
  },
});

/** The guard in front of `/mcp` with a token service that knows TOKEN, can be held open and can fail. */
const createMcpGuard = (t, mode = "enforce", { enabled = true, secret = "" } = {}) => {
  const lookups = { count: 0, active: 0, most: 0, held: null, error: null };
  const authenticateAdminToken = async (token) => {
    lookups.count++;
    lookups.most = Math.max(lookups.most, ++lookups.active);
    try {
      await lookups.held;
      if (lookups.error) throw lookups.error;
      return { authenticated: token === TOKEN };
    } finally {
      lookups.active--;
    }
  };
  const service = (uid) => (uid === "admin::api-token-admin" ? { authenticateAdminToken } : assert.fail(`${uid} was asked for`));
  const env = { ENTRY_GUARD_MODE: mode, ADMIN_PASS_SECRET: secret };
  const guard = createGuard(t, env, { config: { "server.mcp.enabled": enabled }, service });
  const ask = (options, method = "POST") => guard.send("/mcp", method, options);
  const start = (options) => guard.start("/mcp", "POST", options);
  const isKnown = (token) => getMcpTokens(guard.strapi).registry.isKnown(token);
  return { ...guard, lookups, ask, start, isKnown };
};

/** Sends made-up bearers whose lookups wait until `end` is called. */
const flood = async (guard, size) => {
  const lookup = Promise.withResolvers();
  guard.lookups.held = lookup.promise;
  const answers = [];
  const callers = Array.from({ length: size }, (_, index) =>
    guard.ask(bearer(`made-up-${index}`)).then((answer) => answers.push(answer))
  );
  await settled();
  const end = async () => {
    lookup.resolve();
    await Promise.all(callers);
  };
  return { answers, end };
};

const assertUnauthorized = ({ passed, ctx }, label) => {
  assert.deepEqual([passed, ctx.status, JSON.parse(ctx.body), ctx.sent], [0, 401, UNAUTHORIZED, { "content-type": JSON_TYPE }], label);
};
const assertUnavailable = ({ passed, ctx }, label) => {
  const headers = { "content-type": JSON_TYPE, "cache-control": "no-store", "retry-after": "1" };
  assert.deepEqual([passed, ctx.status, JSON.parse(ctx.body), ctx.sent], [0, 503, UNAVAILABLE, headers], label);
};
const assertPassed = ({ passed, ctx }, label) => {
  assert.deepEqual([passed, ctx.status, ctx.body, ctx.sent], [1, 200, undefined, {}], label);
};

describe("the MCP token in the entry guard", () => {
  test("one registry and one check serve a Strapi instance", () => {
    const strapi = {};
    assert.equal(getMcpTokens(strapi), getMcpTokens(strapi));
    assert.notEqual(getMcpTokens(strapi).registry, getMcpTokens({}).registry);
  });

  test("enforce refuses a request without a bearer before its body is read", async (t) => {
    const guard = createMcpGuard(t);
    for (const method of ["POST", "GET", "DELETE", "OPTIONS", "HEAD"]) {
      for (const authorization of [undefined, "Basic x", "Bearer", "Bearer a b"]) {
        assertUnauthorized(await guard.ask({ headers: { authorization } }, method), `${method} ${authorization}`);
      }
    }
    assertUnauthorized(await guard.send("/MCP/", "POST"), "another form of the path");
    assert.equal(guard.lookups.count, 0);
  });

  test("a bearer the service rejects is refused, and callers that send it at once share one lookup", async (t) => {
    const guard = createMcpGuard(t);
    assertUnauthorized(await guard.ask(bearer("made-up")));
    assert.equal(guard.lookups.count, 1);
    const answers = await Promise.all(Array.from({ length: 50 }, () => guard.ask(bearer("shared"))));
    for (const answer of answers) assertUnauthorized(answer);
    assert.equal(guard.lookups.count, 2);
    assert.equal(guard.isKnown("shared"), false);
  });

  test("an accepted token is looked up once", async (t) => {
    const guard = createMcpGuard(t);
    for (const method of ["POST", "POST", "GET"]) assertPassed(await guard.ask(bearer(TOKEN), method));
    assert.equal(guard.lookups.count, 1);
  });

  test("a flood of made-up bearers runs one lookup at a time and never costs a real token a 401", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const known = createMcpGuard(t);
    assertPassed(await known.ask(bearer(TOKEN)));

    const before = known.lookups.count;
    const full = await flood(known, 100);
    assert.deepEqual([full.answers.length, known.lookups.count - before, known.lookups.active], [91, 1, 1]);
    for (const answer of full.answers) assertUnavailable(answer);
    assertPassed(await known.ask(bearer(TOKEN)), "a known token during the flood");
    await full.end();
    assert.deepEqual([known.lookups.count - before, known.lookups.most], [9, 1]);
    for (const answer of full.answers.slice(91)) assertUnauthorized(answer);
    t.mock.timers.tick(60_000);
    assert.deepEqual(known.warnings, [
      "In the last minute the entry guard refused 100 requests: credential check busy /mcp 91, unknown mcp token /mcp 9",
    ]);

    const restarted = createMcpGuard(t);
    const stillFull = await flood(restarted, 100);
    assertUnavailable(await restarted.ask(bearer(TOKEN)), "a new token without a place in the queue");
    await stillFull.end();
    assertPassed(await restarted.ask(bearer(TOKEN)), "the same token on its retry");

    const inQueue = createMcpGuard(t);
    const partial = await flood(inQueue, 5);
    const waiting = inQueue.ask(bearer(TOKEN));
    await settled();
    await partial.end();
    assertPassed(await waiting, "a new token that waited its turn");
    assert.equal(inQueue.lookups.most, 1);

    const tooLong = createMcpGuard(t);
    const slow = await flood(tooLong, 1);
    const impatient = tooLong.ask(bearer(TOKEN));
    await settled();
    t.mock.timers.tick(1000);
    assertUnavailable(await impatient, "a new token that waited a second");
    await slow.end();
    assert.deepEqual(known.errors.concat(restarted.errors, inQueue.errors, tooLong.errors), []);
  });

  test("a bearer sent with the pass in its header reaches the handler during a flood without a lookup", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const withPass = (token, secret = SECRET) => ({
      headers: { ...(token && { authorization: `Bearer ${token}` }), [PASS_HEADER]: secret },
    });
    const guard = createMcpGuard(t, "enforce", { secret: SECRET });
    const full = await flood(guard, 100);
    for (const method of ["GET", "OPTIONS"]) {
      assertPassed(await guard.ask(withPass(TOKEN), method), method);
      assert.equal(guard.isKnown(TOKEN), false, `${method} says nothing about the token`);
    }
    const refused = await guard.ask({ ...withPass("made-up"), ...answering(401) });
    assert.deepEqual([refused.passed, refused.ctx.status, guard.isKnown("made-up")], [1, 401, false]);

    const cookie = `${PASS_COOKIE}=${createAdminPass({ secret: SECRET }).issue()}`;
    const { authorization } = bearer(TOKEN).headers;
    for (const headers of [
      { authorization }, { authorization, cookie }, { authorization, [PASS_HEADER]: `${SECRET}x` }, { authorization, [PASS_HEADER]: "" },
    ]) {
      assertUnavailable(await guard.ask({ headers }), Object.keys(headers).join());
    }
    assertUnauthorized(await guard.ask(withPass(null)), "the pass without a bearer");
    const passOff = createMcpGuard(t);
    const alsoFull = await flood(passOff, 100);
    for (const secret of [SECRET, ""]) assertUnavailable(await passOff.ask(withPass(TOKEN, secret)), "the pass is off");
    await alsoFull.end();

    assert.equal(guard.lookups.count, 1, "the flood's own lookup");
    assertPassed(await guard.ask(withPass(TOKEN)));
    assertPassed(await guard.ask(bearer(TOKEN)), "the token is known once a POST was answered");
    assert.equal(guard.lookups.count, 1);
    await full.end();

    const inQueue = createMcpGuard(t, "enforce", { secret: SECRET });
    const partial = await flood(inQueue, 5);
    let answered = false;
    const waiting = inQueue.ask(withPass(TOKEN, `${SECRET}x`)).finally(() => (answered = true));
    await settled();
    assert.equal(answered, false);
    await partial.end();
    assertPassed(await waiting, "a wrong pass waits like none");
    assert.equal(inQueue.lookups.count, 6);
    assert.deepEqual(guard.errors.concat(passOff.errors, inQueue.errors), []);
  });

  test("a token in use stays known, and only an answered POST counts as use", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2027, 0, 1) });
    for (const [method, status, known] of [
      ["POST", 200, true], ["POST", 202, true], ["POST", 500, false], ["GET", 200, false], ["OPTIONS", 204, false],
    ]) {
      const guard = createMcpGuard(t);
      assertPassed(await guard.ask(bearer(TOKEN)));
      t.mock.timers.tick(23 * HOUR);
      assert.equal((await guard.ask({ ...bearer(TOKEN), ...answering(status) }, method)).passed, 1);
      t.mock.timers.tick(2 * HOUR);
      assert.deepEqual([guard.isKnown(TOKEN), guard.lookups.count], [known, 1], `${method} ${status}`);
    }
  });

  test("a failed lookup asks every caller of it to retry and is logged once a minute without details", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const guard = createMcpGuard(t);
    guard.lookups.error = Object.assign(new Error(`no connection for ${TOKEN}`), { code: "53300" });
    const answers = await Promise.all(Array.from({ length: 3 }, () => guard.ask(bearer(TOKEN))));
    for (const answer of [...answers, await guard.ask(bearer("another"))]) assertUnavailable(answer);
    assert.equal(guard.lookups.count, 2);
    assert.deepEqual(guard.errors, ["The entry guard refused MCP requests whose token it could not check: 53300"]);
    t.mock.timers.tick(60_000);
    assert.deepEqual(guard.warnings, ["In the last minute the entry guard refused 4 requests: credential check failed /mcp 4"]);
    guard.lookups.error = null;
    assertPassed(await guard.ask(bearer(TOKEN)));
  });

  test("a caller that leaves during the lookup is neither passed on nor counted", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const guard = createMcpGuard(t);
    const lookup = Promise.withResolvers();
    guard.lookups.held = lookup.promise;
    const { ctx, answered } = guard.start(bearer(TOKEN));
    await settled();
    ctx.res.destroy();
    ctx.res.emit("close");
    assert.equal((await answered).passed, 0);
    lookup.resolve();
    await settled();
    t.mock.timers.tick(60_000);
    assert.deepEqual([guard.warnings, guard.errors], [[], []]);
  });

  test("a known token whose request ends in 401 is looked up again", async (t) => {
    const guard = createMcpGuard(t);
    assertPassed(await guard.ask(bearer(TOKEN)));
    const revoked = await guard.ask({ ...bearer(TOKEN), ...answering(401) });
    assert.deepEqual([revoked.passed, revoked.ctx.status, guard.lookups.count, guard.isKnown(TOKEN)], [1, 401, 1, false]);
    assertPassed(await guard.ask(bearer(TOKEN)));
    assert.equal(guard.lookups.count, 2);
    for (const status of [200, 405, 500]) await guard.ask({ ...bearer(TOKEN), ...answering(status) });
    assert.equal(guard.isKnown(TOKEN), true);
  });

  test("enforce sums up its refusals", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const guard = createMcpGuard(t);
    await guard.ask();
    await guard.ask(bearer("made-up"));
    t.mock.timers.tick(60_000);
    assert.deepEqual(guard.warnings, [
      "In the last minute the entry guard refused 2 requests: no mcp token /mcp 1, unknown mcp token /mcp 1",
    ]);
  });

  test("log refuses nothing, looks nothing up and learns from the answers", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const guard = createMcpGuard(t, "log");
    const ask = async (token, status, method) => {
      const { passed, ctx } = await guard.ask({ ...(token && bearer(token)), ...answering(status) }, method);
      assert.deepEqual([passed, ctx.status, ctx.body, ctx.sent], [1, status, undefined, {}]);
    };
    await ask(null, 401);
    await ask("made-up", 401);
    assert.equal(guard.isKnown("made-up"), false);
    await ask(TOKEN, 200);
    assert.equal(guard.isKnown(TOKEN), true);
    await ask(TOKEN, 401);
    assert.equal(guard.isKnown(TOKEN), false);
    for (const [status, method] of [[405, "GET"], [200, "GET"], [500, "POST"], [204, "OPTIONS"]]) {
      await ask("stranger", status, method);
      assert.equal(guard.isKnown("stranger"), false, method);
    }
    assert.equal(guard.lookups.count, 0);
    t.mock.timers.tick(60_000);
    assert.deepEqual(guard.warnings, [
      "In the last minute the entry guard would have refused 2 requests: no mcp token /mcp 1, unknown mcp token /mcp 1",
    ]);
    assert.deepEqual(guard.errors, []);
  });

  test("log counts an unknown token that the body parser refuses and passes its error on", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const guard = createMcpGuard(t, "log");
    for (const error of [new UnauthorizedError("Missing or invalid credentials"), new Error("the handler failed")]) {
      const handle = async () => {
        throw error;
      };
      await assert.rejects(guard.ask({ ...bearer("made-up"), handle }), (caught) => caught === error);
    }
    t.mock.timers.tick(60_000);
    assert.deepEqual(guard.warnings, ["In the last minute the entry guard would have refused 1 requests: unknown mcp token /mcp 1"]);
    assert.deepEqual(guard.errors, []);
  });

  test("the guard switched off and a disabled MCP server leave the path alone", async (t) => {
    for (const guard of [createMcpGuard(t, "off"), createMcpGuard(t, "enforce", { enabled: false })]) {
      for (const options of [undefined, bearer("made-up")]) assertPassed(await guard.ask(options));
      assert.equal(guard.lookups.count, 0);
    }
  });
});

describe("the MCP token in a running CMS", { skip: SKIP_REASON }, () => {
  const LIST = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  const CLIENT = { "content-type": JSON_TYPE, accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };
  const PUBLIC_PATHS = [
    "/", "/_health", "/favicon.ico", "/robots.txt", "/uploads/none.png",
    "/.well-known/oauth-authorization-server", "/.well-known/openid-configuration",
  ];
  let app;
  let missingToken;
  let publicAnswers;
  let registration;
  let token;

  const boot = (name, mode, secret = "") =>
    startStrapi({
      name,
      listen: true,
      env: {
        MCP_ENABLED: "true", STOREFRONT_REVALIDATE_URL: "", ENTRY_GUARD_MODE: mode, REQUEST_GATE_MODE: "", ADMIN_PASS_SECRET: secret,
      },
    });
  const list = async (key, method = "POST", extra = {}) => {
    const response = await fetch(`${app.url}/mcp`, {
      method,
      headers: { ...CLIENT, ...(key && { authorization: `Bearer ${key}` }), ...extra },
      body: method === "POST" ? LIST : undefined,
    });
    const text = await response.text();
    const { headers } = response;
    return { status: response.status, type: headers.get("content-type"), challenge: headers.get("www-authenticate"), text };
  };
  const open = async (path, method, { headers, body } = {}) => {
    const response = await fetch(app.url + path, { method, headers, body, redirect: "manual" });
    const [type, allow, location] = ["content-type", "allow", "location"].map((name) => response.headers.get(name));
    return { status: response.status, type, allow, location, text: await response.text() };
  };
  const readPublicPaths = async () => {
    const answers = {};
    for (const path of PUBLIC_PATHS) {
      for (const method of ["GET", "HEAD", "OPTIONS"]) answers[`${method} ${path}`] = await open(path, method);
    }
    return answers;
  };
  const register = async (request = { headers: { "content-type": JSON_TYPE }, body: '{"client_name":"x"}' }) => {
    const { status, type, text } = await open("/register", "POST", request);
    return { status, type, text };
  };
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

  before(async () => {
    app = await boot("entry_guard_mcp_off", "off");
    try {
      missingToken = await list();
      publicAnswers = await readPublicPaths();
      registration = await register();
    } finally {
      await app.stop();
      app = null;
    }
    app = await boot("entry_guard_mcp", "enforce", SECRET);
    const { id: role } = await app.strapi.service("admin::role").getSuperAdmin();
    const owner = await app.strapi.service("admin::user").create({
      email: `owner-${randomUUID()}@example.com`,
      firstname: "Test",
      lastname: "Owner",
      password: "Test-password-1",
      isActive: true,
      roles: [role],
    });
    token = await app.strapi.service("admin::api-token-admin").create(
      {
        name: "Guard",
        description: "",
        lifespan: null,
        adminPermissions: [{ action: "plugin::upload.assets.create", subject: null, properties: {}, conditions: [] }],
      },
      owner
    );
  });

  after(() => app?.stop());

  test("a missing token gets the answer of the MCP server itself", async () => {
    assert.deepEqual([missingToken.status, JSON.parse(missingToken.text)], [401, UNAUTHORIZED]);
    assert.deepEqual(await list(), missingToken);
    assert.deepEqual(await list(null, "GET"), missingToken);
    assert.deepEqual(await list("made-up"), missingToken);
  });

  test("public paths are read as without the guard, and a client that registers gets the same answer", async () => {
    assert.deepEqual(await readPublicPaths(), publicAnswers);
    assert.deepEqual(
      [registration.status, JSON.parse(registration.text)],
      [404, { error: "not_found", error_description: "OAuth is not supported" }]
    );
    assert.deepEqual(await register(), registration);
  });

  test("a body no parser can read is refused on every public path without an error line", async (t) => {
    const errors = t.mock.method(app.strapi.log, "error", () => {});
    for (const request of [
      { headers: { "content-type": JSON_TYPE }, body: "{bad" },
      { headers: { "content-type": JSON_TYPE, "content-encoding": "foo" }, body: "{}" },
      { headers: { "content-type": "multipart/form-data" }, body: "x" },
    ]) {
      const label = JSON.stringify(request.headers);
      for (const path of PUBLIC_PATHS) {
        const { status, allow, text } = await open(path, "POST", request);
        assert.deepEqual([status, allow, text], [405, "GET, HEAD, OPTIONS", ""], `${path} ${label}`);
      }
      assert.deepEqual(await register(request), registration, label);
    }
    assert.equal(errors.mock.callCount(), 0);
  });

  test("during a flood of made-up bearers a new token is answered when the pass comes with it", async (t) => {
    const { registry } = getMcpTokens(app.strapi);
    const service = app.strapi.service("admin::api-token-admin");
    const authenticate = service.authenticateAdminToken.bind(service);
    const lookup = Promise.withResolvers();
    const checked = [];
    t.mock.method(service, "authenticateAdminToken", async (key) => {
      checked.push(key);
      if (key !== token.accessKey) await lookup.promise;
      return authenticate(key);
    });
    const callers = Array.from({ length: 40 }, (_, index) => list(`made-up-${index}`));
    try {
      const refused = await Promise.race(callers);
      assert.equal(refused.status, 503);
      assert.equal((await list(token.accessKey)).status, 503);
      assert.equal(registry.isKnown(token.accessKey), false);
      const answered = await list(token.accessKey, "POST", { [PASS_HEADER]: SECRET });
      assert.equal(answered.status, 200, answered.text);
      assert.match(answered.text, /media_upload_image/);
      assert.equal(checked.filter((key) => key === token.accessKey).length, 1, "the MCP server's own lookup");
      assert.equal((await list(token.accessKey)).status, 200, "known without the pass from now on");
    } finally {
      lookup.resolve();
      await Promise.all(callers);
      registry.reject(token.accessKey);
    }
  });

  test("a real token is answered and looked up by the guard once", async (t) => {
    const lookup = t.mock.method(app.strapi.service("admin::api-token-admin"), "authenticateAdminToken");
    const ask = async () => {
      const { status, text } = await list(token.accessKey);
      assert.equal(status, 200, text);
      assert.match(text, /media_upload_image/);
    };
    const first = await queriesOf(ask);
    assert.equal(lookup.mock.callCount(), 2, "the guard's lookup and the MCP server's own");
    const second = await queriesOf(ask);
    assert.equal(lookup.mock.callCount(), 3, "the MCP server's own");
    assert.ok(second.length < first.length, `${second.length} queries after ${first.length}`);
    assert.equal((await list(token.accessKey, "GET")).status, 405);
  });

  test("an unknown bearer is refused before its declared body arrives", { timeout: 5000 }, async (t) => {
    const socket = connect(new URL(app.url).port, "127.0.0.1");
    t.after(() => socket.destroy());
    const answered = new Promise((resolve, reject) => socket.once("data", resolve).once("error", reject));
    socket.write(
      `POST /mcp HTTP/1.1\r\nHost: cms\r\nAuthorization: Bearer ${randomUUID()}\r\n` +
        `Content-Type: application/json\r\nContent-Length: ${200 * 1024}\r\n\r\n`
    );
    const [head, body] = String(await answered).split("\r\n\r\n");
    assert.match(head, /^HTTP\/1\.1 401 /);
    assert.deepEqual(JSON.parse(body), UNAUTHORIZED);
  });

  test("a deleted token is refused on its next request and is unknown afterwards", async () => {
    const { registry } = getMcpTokens(app.strapi);
    assert.equal((await list(token.accessKey)).status, 200);
    assert.equal(registry.isKnown(token.accessKey), true);
    await app.strapi.service("admin::api-token-admin").revoke(token.id);
    assert.deepEqual(await list(token.accessKey), missingToken);
    assert.equal(registry.isKnown(token.accessKey), false);
    assert.deepEqual(await list(token.accessKey), missingToken);
  });
});
