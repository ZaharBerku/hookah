import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { Agent, createServer, request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

const require = createRequire(import.meta.url);
const middlewaresConfig = require("../config/middlewares.js");
const Koa = require("koa");
const strapiRequire = createRequire(require.resolve("@strapi/strapi/package.json"));
const { body: strapiBody } = require(join(strapiRequire.resolve("@strapi/core/package.json"), "../dist/middlewares/body.js"));
const { errors: strapiErrors } = require(join(strapiRequire.resolve("@strapi/core/package.json"), "../dist/middlewares/errors.js"));
const { MAX_BASE64_BYTES } = require("../src/media/mcp-upload-tool.js");
const { getRegistry } = require("../src/net/request-gate.js");
const { withCallerLimits } = require("../src/net/body-limits.js");

const KIB = 1024;
const MIB = KIB * KIB;
const JSON_TYPE = "application/json";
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
  const logged = [];

  const accepts = (token) => ({
    authenticateAdminToken: async (given) => {
      checks++;
      return { authenticated: given === token };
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
    assert.equal((await sendForm(url, "/upload", upload, token)).status, 413);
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
    assert.equal((await send(url, "/mcp", image, { ...bearer("other"), declared: true })).status, 413);
    assert.equal((await send(url, "/mcp", image, { ...bearer("session"), declared: true })).status, 413);
    assert.equal((await send(url, "/content-manager/x", image, token)).status, 413);
  });
});
