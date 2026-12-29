import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { Agent, createServer, request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { withEnv } from "./support/entry-guard.mjs";

const require = createRequire(import.meta.url);
const middlewaresConfig = require("../config/middlewares.js");
const Koa = require("koa");
const strapiRequire = createRequire(require.resolve("@strapi/strapi/package.json"));
const { body: strapiBody } = require(join(strapiRequire.resolve("@strapi/core/package.json"), "../dist/middlewares/body.js"));
const { errors: strapiErrors } = require(join(strapiRequire.resolve("@strapi/core/package.json"), "../dist/middlewares/errors.js"));
const { MAX_BASE64_BYTES } = require("../src/media/mcp-upload-tool.js");
const { getRegistry } = require("../src/net/request-gate.js");
const { withCallerLimits } = require("../src/net/body-limits.js");
const { getMcpTokens } = require("../src/net/mcp-tokens.js");
const entryGuard = require("../src/middlewares/entry-guard.js");

const KIB = 1024;
const MIB = KIB * KIB;
const JSON_TYPE = "application/json";

const until = async (condition) => {
  for (let waited = 0; !condition(); waited += 5) {
    assert.ok(waited < 3000, "waited too long");
    await delay(5);
  }
};
const BOUNDARY = "limits";

const jsonOf = (bytes) => `{"a":"${"x".repeat(bytes - 8)}"}`;
const part = (headers, content) =>
  Buffer.concat([Buffer.from(`--${BOUNDARY}\r\n${headers}\r\n\r\n`), Buffer.from(content), Buffer.from("\r\n")]);
const filePart = (content, name = "files") =>
  part(`Content-Disposition: form-data; name="${name}"; filename="a.png"\r\nContent-Type: image/png`, content);
const fieldPart = (content, name = "note") => part(`Content-Disposition: form-data; name="${name}"`, content);
const form = (...parts) => Buffer.concat([...parts, Buffer.from(`--${BOUNDARY}--\r\n`)]);

// A closed connection could lose the answer to a body that is still being sent.
const agent = new Agent({ keepAlive: true });

/** Sends a body in 64 KiB chunks; without `declared` it goes out chunked, with no Content-Length. */
const send = (url, path, body, { type = JSON_TYPE, declared = false, headers = {}, method = "POST" } = {}) =>
  new Promise((resolve, reject) => {
    const bytes = Buffer.from(body);
    const request = httpRequest(`${url}${path}`, {
      method,
      agent,
      headers: {
        "content-type": type,
        ...(declared ? { "content-length": bytes.length } : { "transfer-encoding": "chunked" }),
        ...headers,
      },
    });
    let answered = false;
    request.on("response", (response) => {
      answered = true;
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => (text += chunk));
      response.on("end", () => {
        request.destroy();
        resolve({ status: response.statusCode, body: text, sent });
      });
    });
    request.on("error", (error) => (answered ? undefined : reject(error)));
    let sent = 0;
    const write = () => {
      if (answered) return;
      if (sent >= bytes.length) return request.end();
      const chunk = bytes.subarray(sent, sent + 64 * KIB);
      sent += chunk.length;
      request.write(chunk, () => setImmediate(write));
    };
    write();
  });

/** Announces a body, sends none of it and waits for the answer. */
const announce = (url, path, { length, type = JSON_TYPE, headers = {} }) =>
  new Promise((resolve, reject) => {
    const request = httpRequest(`${url}${path}`, {
      method: "POST",
      headers: { "content-type": type, "content-length": length, ...headers },
    });
    request.on("error", reject);
    request.on("response", async (response) => {
      let text = "";
      for await (const chunk of response) text += chunk;
      request.destroy();
      resolve({ status: response.statusCode, headers: response.headers, body: text });
    });
    request.flushHeaders();
  });

const sendForm = (url, path, body, options) =>
  send(url, path, body, { type: `multipart/form-data; boundary=${BOUNDARY}`, ...options });

const bodyEntries = middlewaresConfig.filter((entry) => (entry.name ?? entry) === "strapi::body");

describe("the body parser's configuration", () => {
  test("the parser is listed once, with its limits", () => {
    assert.equal(bodyEntries.length, 1);
    const { jsonLimit, formLimit, textLimit, formidable } = bodyEntries[0].config;
    assert.deepEqual({ jsonLimit, formLimit, textLimit }, { jsonLimit: "256kb", formLimit: "256kb", textLimit: "256kb" });
    const { maxFileSize, maxFiles, maxFieldsSize } = formidable;
    assert.deepEqual({ maxFileSize, maxFiles, maxFieldsSize }, { maxFileSize: 15 * MIB, maxFiles: 10, maxFieldsSize: 256 * KIB });
  });

  test("only a malformed carrier notification is answered as an empty one", () => {
    const { onError } = bodyEntries[0].config;
    const malformed = Object.assign(new SyntaxError("invalid JSON"), { status: 400 });
    const context = (path, method = "POST") => ({ path, method, request: {} });
    const webhook = context("/api/order-tracking/webhook");
    onError(malformed, webhook);
    assert.deepEqual(webhook.request.body, {});
    assert.throws(() => onError(malformed, context("/api/products")), (error) => error === malformed);
    assert.throws(() => onError(malformed, context("/api/order-tracking/webhook", "PUT")), (error) => error === malformed);
    const aborted = Object.assign(new Error("request aborted"), { status: 400 });
    assert.throws(() => onError(aborted, webhook), (error) => error === aborted);
    const large = Object.assign(new Error("request entity too large"), { status: 413 });
    assert.throws(() => onError(large, webhook), { name: "PayloadTooLargeError" });
  });
});

describe("the real parser behind the limits", () => {
  let server;
  let url;
  let uploads;
  let reached;
  let checks;
  let held;
  let handling = 0;
  const logged = [];

  const accepts = (token) => ({
    authenticateAdminToken: async (given) => {
      checks++;
      await held;
      if (given.startsWith("unlucky")) throw Object.assign(new Error(`no connection for ${given}`), { code: "53300" });
      return { authenticated: given === token || given.startsWith("leaving-") };
    },
  });

  before(async () => {
    uploads = mkdtempSync(join(tmpdir(), "body-limits-"));
    const strapi = {
      config: { get: (_key, fallback) => fallback },
      plugin: () => ({ config: () => "/graphql" }),
      log: { error: (error) => logged.push(error), warn() {} },
      service: () => accepts("mcp-token"),
      sessionManager: () => ({ validateAccessToken: (token) => ({ isValid: token === "session" }) }),
      auth: {
        authenticate: async (ctx) => {
          if (ctx.get("authorization") !== "Bearer api-token") return ctx.unauthorized("no");
          ctx.state.auth = { strategy: { name: "content-api-token" } };
        },
      },
    };
    global.strapi = strapi;
    const app = new Koa();
    app.silent = true;
    app.context.payloadTooLarge = function payloadTooLarge(message) {
      this.status = 413;
      this.body = message;
    };
    app.context.notFound = function notFound() {
      this.status = 404;
    };
    app.use(async (_ctx, next) => {
      handling++;
      await next().finally(() => handling--);
    });
    app.use(strapiErrors());
    const { config } = bodyEntries[0];
    const withUploads = { ...config, formidable: { ...config.formidable, uploadDir: uploads } };
    app.use(withCallerLimits(strapiBody)(withUploads, { strapi }));
    app.use((ctx) => {
      const { files } = ctx.request;
      const stored = Object.values(files ?? {}).flat();
      reached = { body: ctx.request.body, files: stored.map(({ size }) => size), onDisk: stored.every(({ filepath }) => existsSync(filepath)) };
      ctx.body = "ok";
    });
    server = createServer(app.callback());
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    delete global.strapi;
    agent.destroy();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    rmSync(uploads, { recursive: true, force: true });
  });

  const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` } });

  test("a chunked body of any type stops at 256 KiB, wherever it is sent", async () => {
    for (const path of ["/api/products", "/graphql?storefront=catalog", "/admin/login", "/mcp"]) {
      assert.equal((await send(url, path, jsonOf(256 * KIB))).status, 200, path);
      const refused = await send(url, path, jsonOf(8 * MIB));
      assert.equal(refused.status, 413, path);
      assert.ok(refused.sent < 8 * MIB, `${path} read ${refused.sent} bytes`);
    }
    assert.deepEqual(logged, [], "a refused body writes no log line");
    const large = "a=".padEnd(256 * KIB + 1, "x");
    for (const type of ["application/x-www-form-urlencoded", "text/plain"]) {
      assert.equal((await send(url, "/admin/login", large, { type })).status, 413, type);
      assert.equal((await send(url, "/admin/login", large.slice(0, -1), { type })).status, 200, type);
    }
    assert.deepEqual(logged, [], "a refused form writes no log line");
  });

  test("a chunked form from an unknown caller stops at 256 KiB and leaves no file", async () => {
    const long = "n".repeat(8 * KIB);
    const forms = {
      file: form(filePart(Buffer.alloc(4 * MIB))),
      field: form(fieldPart(Buffer.alloc(4 * MIB, "x"))),
      names: form(...Array.from({ length: 512 }, () => fieldPart("", long))),
      header: Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: ${"x".repeat(4 * MIB)}`),
    };
    for (const [name, body] of Object.entries(forms)) {
      for (const path of ["/admin/login", "/upload", "/api/upload", "/mcp"]) {
        assert.equal((await sendForm(url, path, body)).status, 413, `${name} to ${path}`);
        assert.equal((await sendForm(url, path, body, { declared: true })).status, 413, `declared ${name} to ${path}`);
      }
    }
    reached = null;
    assert.equal((await sendForm(url, "/upload", form(filePart("png"), fieldPart("kept")))).status, 200);
    assert.deepEqual(reached, { body: { note: "kept" }, files: [], onDisk: true });
    assert.deepEqual(readdirSync(uploads), []);
    assert.deepEqual(logged, [], "a refused form writes no log line");
  });

  test("a large body with an expired session gets the 401 that makes the admin panel refresh it", async () => {
    const expired = bearer("expired");
    const unauthorized = {
      data: null,
      error: { status: 401, name: "UnauthorizedError", message: "Missing or invalid credentials", details: {} },
    };
    const multipart = `multipart/form-data; boundary=${BOUNDARY}`;
    reached = null;
    for (const [path, type] of [["/upload", multipart], ["/content-manager/x", JSON_TYPE]]) {
      const unread = await announce(url, path, { length: 256 * KIB + 1, type, ...expired });
      assert.deepEqual([unread.status, JSON.parse(unread.body)], [401, unauthorized], path);
      assert.equal((await announce(url, path, { length: 256 * KIB + 1, type })).status, 413, `${path} without a bearer`);
    }
    const upload = form(filePart(Buffer.alloc(4 * MIB)));
    for (const chunked of [
      await sendForm(url, "/upload", upload, expired),
      await send(url, "/content-manager/x", jsonOf(8 * MIB), expired),
    ]) {
      assert.deepEqual([chunked.status, JSON.parse(chunked.body)], [401, unauthorized]);
    }
    assert.equal(reached, null);
    assert.equal((await send(url, "/content-manager/x", jsonOf(256 * KIB), expired)).status, 200);
    assert.deepEqual(logged, []);
  });

  test("a client that leaves during the credential check is dropped without a log line", async () => {
    for (const type of [JSON_TYPE, `multipart/form-data; boundary=${BOUNDARY}`]) {
      const check = Promise.withResolvers();
      held = check.promise;
      checks = 0;
      reached = null;
      const request = httpRequest(`${url}/mcp`, {
        method: "POST",
        headers: { "content-type": type, "content-length": MIB, authorization: `Bearer leaving-${type.length}` },
      });
      request.on("error", () => {});
      request.write("{");
      await until(() => checks === 1);
      request.destroy();
      await until(() => handling === 0);
      check.resolve();
      await delay(50);
      assert.equal(reached, null);
      assert.deepEqual(logged, []);
    }
    held = null;
  });

  test("a check that is busy or fails asks for a retry and reads no body", async () => {
    const check = Promise.withResolvers();
    held = check.promise;
    checks = 0;
    const length = 700 * KIB;
    const first = announce(url, "/mcp", { length, ...bearer("first") });
    await until(() => checks === 1);
    const busy = await announce(url, "/mcp", { length, ...bearer("second") });
    assert.deepEqual([busy.status, busy.body], [503, JSON.stringify({ error: "BUSY" })]);
    assert.equal(busy.headers["retry-after"], "1");
    assert.equal(busy.headers["cache-control"], "no-store");
    check.resolve();
    held = null;
    assert.equal((await first).status, 401);
    assert.deepEqual(logged, []);
    for (const token of ["unlucky", "unlucky-again"]) {
      const failed = await announce(url, "/mcp", { length, ...bearer(token) });
      assert.deepEqual([failed.status, failed.body, failed.headers["retry-after"]], [503, busy.body, "1"]);
      assert.equal("x-request-not-started" in failed.headers, false);
    }
    assert.deepEqual(logged.splice(0), ["The body parser could not check a credential: 53300"]);
  });

  test("a form that no parser reads does not bring the process down", async () => {
    const body = form(fieldPart(Buffer.alloc(MIB, "x")));
    assert.equal((await sendForm(url, "/graphql", body)).status, 200);
    assert.equal((await sendForm(url, "/api/products", body, { method: "DELETE" })).status, 200);
    assert.equal((await send(url, "/admin/login", "{}")).status, 200);
  });

  test("an administrator keeps 1 MB of JSON and uploads up to 15 MiB in ten files", async () => {
    const session = bearer("session");
    assert.equal((await send(url, "/content-manager/x", jsonOf(MIB), session)).status, 200);
    assert.equal((await send(url, "/content-manager/x", jsonOf(MIB), { ...session, declared: true })).status, 200);
    assert.equal((await send(url, "/content-manager/x", jsonOf(MIB + 1), session)).status, 413);
    assert.equal((await send(url, "/api/products", jsonOf(MIB), session)).status, 413);

    assert.equal((await sendForm(url, "/upload", form(filePart(Buffer.alloc(15 * MIB))), session)).status, 200);
    assert.deepEqual(reached.files, [15 * MIB]);
    assert.equal(reached.onDisk, true);
    const half = Buffer.alloc(8 * MIB);
    const over = await sendForm(url, "/upload", form(filePart(half), filePart(half)), session);
    assert.deepEqual([over.status, over.body], [413, "FileTooBig"]);

    const files = (count) => form(...Array.from({ length: count }, () => filePart("png")));
    assert.equal((await sendForm(url, "/upload", files(10), session)).status, 200);
    assert.equal(reached.files.length, 10);
    assert.equal((await sendForm(url, "/upload", files(11), session)).status, 413);
    assert.equal((await sendForm(url, "/upload", form(fieldPart(Buffer.alloc(257 * KIB, "x"))), session)).status, 413);
    assert.equal((await sendForm(url, "/upload", Buffer.from("--limits\r\nbroken"), session)).status, 400);
  });

  test("a content API token uploads files and nothing else over 256 KiB", async () => {
    const token = bearer("api-token");
    const upload = form(filePart(Buffer.alloc(MIB)));
    assert.equal((await sendForm(url, "/api/upload", upload, token)).status, 200);
    assert.deepEqual(reached.files, [MIB]);
    assert.equal((await sendForm(url, "/api/upload", upload, bearer("other"))).status, 413);
    assert.equal((await sendForm(url, "/api/products", upload, token)).status, 413);
    assert.equal((await sendForm(url, "/upload", upload, token)).status, 401);
    assert.equal((await send(url, "/api/upload", jsonOf(MIB), token)).status, 413);
  });

  test("an MCP token sends the largest image its tool takes, and is looked up only for a large body", async () => {
    checks = 0;
    const image = JSON.stringify({ base64: randomBytes(MAX_BASE64_BYTES).toString("base64") });
    const token = bearer("mcp-token");
    assert.equal((await send(url, "/mcp", "{}", { ...token, declared: true })).status, 200);
    assert.equal((await fetch(`${url}/mcp`, { headers: token.headers })).status, 200);
    assert.equal(checks, 0);
    for (const declared of [true, false]) {
      assert.equal((await send(url, "/mcp", image, { ...token, declared })).status, 200);
      assert.equal((await send(url, "/MCP/", image, { ...token, declared })).status, 200);
    }
    assert.equal(checks, 1);
    assert.equal((await send(url, "/mcp", image, { ...bearer("other"), declared: true })).status, 401);
    assert.equal((await send(url, "/mcp", image, { ...bearer("session"), declared: true })).status, 401);
    assert.equal((await send(url, "/content-manager/x", image, token)).status, 401);
    assert.equal((await send(url, "/mcp", image, { declared: true })).status, 413);
  });

  /** The guard in front of the real parser; `handle(ctx)` answers what the parser lets through. */
  const serveGuarded = async (t, mode, { isAccepted, handle }) => {
    withEnv(t, { ENTRY_GUARD_MODE: mode });
    const lookups = [];
    const warnings = [];
    const errors = [];
    const strapi = {
      ...global.strapi,
      config: { get: (key, fallback) => (key === "server.mcp.enabled" ? true : fallback) },
      log: { info() {}, warn: (message) => warnings.push(message), error: (message) => errors.push(message) },
      service: () => ({
        authenticateAdminToken: async (given) => {
          lookups.push(given);
          return { authenticated: isAccepted(given) };
        },
      }),
    };
    const app = new Koa();
    app.use(strapiErrors());
    app.use(entryGuard({}, { strapi }));
    app.use(withCallerLimits(strapiBody)(bodyEntries[0].config, { strapi }));
    app.use(handle);
    const guarded = createServer(app.callback());
    await new Promise((done) => guarded.listen(0, "127.0.0.1", done));
    t.after(() => {
      guarded.closeAllConnections();
      guarded.close();
    });
    const ask = (token, bytes) =>
      send(`http://127.0.0.1:${guarded.address().port}`, "/mcp", jsonOf(bytes), { ...bearer(token), declared: true });
    return { strapi, lookups, warnings, errors, ask };
  };
  const answerSize = (ctx) => {
    ctx.body = String(ctx.request.body.a.length);
  };

  test("a token the entry guard has accepted is not looked up again for a large body", async (t) => {
    const { lookups, errors, ask } = await serveGuarded(t, "enforce", {
      isAccepted: (token) => token === "mcp-token",
      handle: answerSize,
    });
    for (const bytes of [KIB, 600 * KIB]) {
      const { status, body } = await ask("mcp-token", bytes);
      assert.deepEqual([status, body], [200, String(bytes - 8)]);
      assert.equal(lookups.length, 1);
    }
    assert.deepEqual(errors, []);
  });

  test("a revoked token loses its larger body once the MCP server has refused it, with the entry guard off", async (t) => {
    let revoked = false;
    const { strapi, lookups, errors, ask } = await serveGuarded(t, "off", {
      isAccepted: () => !revoked,
      handle: (ctx) => {
        if (revoked) ctx.status = 401;
        else answerSize(ctx);
      },
    });
    const { registry } = getMcpTokens(strapi);
    const large = 600 * KIB;
    assert.equal((await ask("mcp-token", large)).status, 200);
    assert.deepEqual([registry.isKnown("mcp-token"), lookups.length], [true, 1]);
    revoked = true;
    assert.equal((await ask("mcp-token", large)).status, 401);
    assert.deepEqual([registry.isKnown("mcp-token"), lookups.length], [false, 1]);
    assert.equal((await ask("mcp-token", large)).status, 401);
    assert.deepEqual([registry.isKnown("mcp-token"), lookups.length], [false, 2]);
    assert.deepEqual(errors, []);
  });

  test("the entry guard on log counts an unknown token whose large body the parser refuses", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { lookups, warnings, errors, ask } = await serveGuarded(t, "log", {
      isAccepted: () => false,
      handle: () => assert.fail("The refused request went on"),
    });
    const { status, body } = await ask("made-up", 600 * KIB);
    assert.deepEqual([status, JSON.parse(body).error.name, lookups.length], [401, "UnauthorizedError", 1]);
    t.mock.timers.tick(60_000);
    assert.deepEqual(warnings, ["In the last minute the entry guard would have refused 1 requests: unknown mcp token /mcp 1"]);
    assert.deepEqual(errors, []);
  });
});
