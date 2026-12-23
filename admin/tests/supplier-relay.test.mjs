import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { after, before, beforeEach, describe, test } from "node:test";
import zlib from "node:zlib";

const require = createRequire(import.meta.url);
const { httpsGet } = require("../src/net/https-get.js");
const { relayFor } = require("../src/net/relay.js");
const { createHttpClient } = require("../src/supplier-watch/http.js");
const { createHandler } = require("../../supplier-relay/api/fetch.js");

const SECRET = "relay-test-secret";

const listen = (server) =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`)));

const readBody = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

describe("supplier relay", () => {
  const routes = new Map();
  const upstreamRequests = [];
  const relayedUrls = [];
  let upstream;
  let relay;
  let handler;
  let relayHits = 0;
  let upstreamBase;
  let env;

  before(async () => {
    upstream = http.createServer(async (req, res) => {
      upstreamRequests.push({ method: req.method, url: req.url, headers: req.headers, body: await readBody(req) });
      const route = routes.get(req.url.split("?")[0]);
      if (route) route(req, res);
      else res.writeHead(404).end();
    });
    upstreamBase = await listen(upstream);
    handler = createHandler({
      env: { RELAY_SECRET: SECRET, RELAY_HOSTS: "shop.example" },
      request: (url, options, callback) => {
        relayedUrls.push(url.href);
        return http.request(new URL(url.pathname + url.search, upstreamBase), options, callback);
      },
    });
    relay = http.createServer((req, res) => {
      relayHits += 1;
      return handler(req, res);
    });
    env = {
      SUPPLIER_RELAY_URL: `${await listen(relay)}/api/fetch`,
      SUPPLIER_RELAY_SECRET: SECRET,
      SUPPLIER_RELAY_HOSTS: "shop.example",
    };
  });

  after(() => {
    upstream.close();
    relay.close();
  });

  beforeEach(() => {
    routes.clear();
    upstreamRequests.length = 0;
    relayedUrls.length = 0;
    relayHits = 0;
  });

  const relayedClient = (values = env) =>
    createHttpClient({
      cookies: true,
      delayMs: 0,
      minRetryDelayMs: 0,
      sleep: async () => {},
      request: (url, init) => httpsGet(url, { ...init, env: values, send: http.request }),
    });

  const callHandler = async (req) => {
    const result = { headers: {} };
    const base = { method: "POST", headers: { authorization: `Bearer ${SECRET}` } };
    await handler(
      Object.defineProperties(base, Object.getOwnPropertyDescriptors(req)),
      {
        setHeader: (name, value) => (result.headers[name] = value),
        end: (text) => (result.json = JSON.parse(text)),
        set statusCode(value) {
          result.status = value;
        },
      }
    );
    return result;
  };

  const get = (url, options = {}) =>
    httpsGet(new URL(url), {
      env,
      send: http.request,
      maxBytes: 100_000,
      tooLarge: () => new Error("too large"),
      ...options,
    });

  const callRelay = (payload, { method = "POST", secret = SECRET } = {}) =>
    new Promise((resolve, reject) => {
      const request = http.request(
        env.SUPPLIER_RELAY_URL,
        { method, headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" } },
        async (res) => resolve({ status: res.statusCode, json: JSON.parse(await readBody(res)) })
      );
      request.on("error", reject);
      request.end(method === "POST" ? JSON.stringify(payload) : undefined);
    });

  test("applies only to listed hosts and needs both the address and the secret", () => {
    const at = (host, values = env) => relayFor(new URL(`https://${host}/`), values);
    assert.equal(at("shop.example").secret, SECRET);
    assert.equal(at("OPT.shop.example").endpoint.href, env.SUPPLIER_RELAY_URL);
    assert.equal(at("notshop.example"), null);
    assert.equal(at("shop.example.evil.test"), null);
    assert.equal(at("shop.example", { ...env, SUPPLIER_RELAY_SECRET: "" }), null);
    assert.equal(at("shop.example", { ...env, SUPPLIER_RELAY_URL: " " }), null);
    assert.equal(at("shop.example", { ...env, SUPPLIER_RELAY_HOSTS: undefined }), null);
  });

  test("fetches a listed host through the relay and decodes the body", async () => {
    const text = "<p>Кальян</p>".repeat(50);
    routes.set("/list", (req, res) =>
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "br" }).end(zlib.brotliCompressSync(text))
    );
    const result = await get("https://opt.shop.example/list?page=2", {
      decompress: true,
      headers: { "User-Agent": "Mozilla/5.0 test", Cookie: "sid=abc", "X-Internal": "no" },
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.toString("utf8"), text);
    assert.equal(result.headers["content-type"], "text/html; charset=utf-8");
    assert.deepEqual(relayedUrls, ["https://opt.shop.example/list?page=2"]);
    const [seen] = upstreamRequests;
    assert.equal(seen.method, "GET");
    assert.equal(seen.url, "/list?page=2");
    assert.equal(seen.headers["user-agent"], "Mozilla/5.0 test");
    assert.equal(seen.headers.cookie, "sid=abc");
    assert.equal(seen.headers.authorization, undefined);
    assert.equal(seen.headers["x-internal"], undefined);

    const raw = await get("https://opt.shop.example/list");
    assert.deepEqual(raw.body, zlib.brotliCompressSync(text));
  });

  test("forwards a form post and returns the redirect with its cookies", async () => {
    routes.set("/login", (req, res) =>
      res.writeHead(302, { location: "/account", "set-cookie": ["sid=one; Path=/", "lang=uk; Path=/"] }).end()
    );
    const body = "email=dealer%40shop.example&password=p%26ss";
    const result = await get("https://shop.example/login", {
      method: "POST",
      body,
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": "1" },
    });
    assert.equal(result.status, 302);
    assert.equal(result.body, null);
    assert.equal(result.headers.location, "/account");
    assert.deepEqual(result.headers["set-cookie"], ["sid=one; Path=/", "lang=uk; Path=/"]);
    const [seen] = upstreamRequests;
    assert.equal(seen.method, "POST");
    assert.equal(seen.body, body);
    assert.equal(seen.headers["content-type"], "application/x-www-form-urlencoded");
    assert.equal(seen.headers["content-length"], String(Buffer.byteLength(body)));
  });

  test("returns an upstream block as its status without a body", async () => {
    routes.set("/blocked", (req, res) => res.writeHead(403, { "content-type": "text/html" }).end("blocked"));
    const result = await get("https://shop.example/blocked");
    assert.equal(result.status, 403);
    assert.equal(result.body, null);
  });

  test("fails without touching the supplier when the relay rejects the secret or the host", async () => {
    routes.set("/list", (req, res) => res.writeHead(200).end("ok"));
    await assert.rejects(
      get("https://shop.example/list", { env: { ...env, SUPPLIER_RELAY_SECRET: "wrong" } }),
      /relay answered HTTP 401/
    );
    await assert.rejects(
      get("https://other.example/list", { env: { ...env, SUPPLIER_RELAY_HOSTS: "other.example" } }),
      /relay answered HTTP 403/
    );
    assert.equal(upstreamRequests.length, 0);
  });

  test("refuses a body that outgrows the limit once decoded", async () => {
    routes.set("/big", (req, res) =>
      res.writeHead(200, { "content-encoding": "gzip" }).end(zlib.gzipSync(Buffer.alloc(50_000, "a")))
    );
    await assert.rejects(get("https://shop.example/big", { decompress: true, maxBytes: 1000 }), /too large/);
    await assert.rejects(get("https://shop.example/big", { maxBytes: 10 }), /too large/);
  });

  test("requests hosts outside the list directly", async () => {
    routes.set("/direct", (req, res) => res.writeHead(200).end("direct"));
    const result = await get(`${upstreamBase}/direct`, { get: http.get });
    assert.equal(result.body.toString("utf8"), "direct");
    assert.deepEqual(relayedUrls, []);
  });

  test("keeps a dealer session across relayed requests", async () => {
    routes.set("/login", (req, res) => res.writeHead(302, { location: "/account", "set-cookie": "sid=dealer; Path=/" }).end());
    routes.set("/account", (req, res) =>
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`cookie:${req.headers.cookie ?? "none"}`)
    );
    const { fetchText } = relayedClient();
    const result = await fetchText("https://opt.shop.example/login", { form: { email: "dealer@shop.example", password: "p" } });
    assert.equal(result.url, "https://opt.shop.example/account");
    assert.equal(result.text, "cookie:sid=dealer");
    assert.deepEqual(upstreamRequests.map(({ method, url }) => `${method} ${url}`), ["POST /login", "GET /account"]);
  });

  test("does not retry what the relay refuses", async () => {
    routes.set("/list", (req, res) => res.writeHead(200).end("ok"));
    const { fetchText } = relayedClient({ ...env, SUPPLIER_RELAY_SECRET: "wrong" });
    await assert.rejects(fetchText("https://shop.example/list"), (error) => {
      assert.equal(error.code, "RELAY_REFUSED");
      assert.equal(error.retryable, false);
      assert.equal(error.status, null);
      assert.match(error.message, /relay answered HTTP 401/);
      return true;
    });
    assert.equal(relayHits, 1);
    assert.equal(upstreamRequests.length, 0);
  });

  test("retries when the supplier drops the connection behind the relay", async () => {
    let dropped = false;
    routes.set("/flaky", (req, res) => {
      if (dropped) return res.writeHead(200, { "content-type": "text/html" }).end("<p>whole</p>");
      dropped = true;
      return req.socket.destroy();
    });
    const result = await relayedClient().fetchText("https://shop.example/flaky");
    assert.equal(result.text, "<p>whole</p>");
    assert.equal(relayHits, 2);
  });

  test("reports a response the relay cannot carry without retrying", async () => {
    routes.set("/huge", (req, res) => res.writeHead(200).end(Buffer.alloc(3 * 1024 * 1024 + 1, "a")));
    await assert.rejects(relayedClient().fetchText("https://shop.example/huge", { maxBytes: 10 * 1024 * 1024 }), (error) => {
      assert.equal(error.code, "RELAY_REFUSED");
      assert.match(error.message, /relay: upstream response is larger than 3145728 bytes/);
      return true;
    });
    assert.equal(relayHits, 1);
  });

  test("fails before any request when the relay address is unusable", async () => {
    routes.set("/list", (req, res) => res.writeHead(200).end("ok"));
    await assert.rejects(get("https://shop.example/list", { env: { ...env, SUPPLIER_RELAY_URL: "not a url" } }), {
      code: "RELAY_REFUSED",
    });
    await assert.rejects(get("https://shop.example/list", { send: undefined }), { code: "ERR_INVALID_PROTOCOL" });
    assert.equal(relayHits, 0);
    assert.equal(upstreamRequests.length, 0);
  });

  test("accepts a body the platform has already parsed", async () => {
    routes.set("/list", (req, res) => res.writeHead(200, { "content-type": "text/html" }).end("parsed"));
    const ok = await callHandler({ body: { url: "https://shop.example/list" } });
    assert.equal(ok.status, 200);
    assert.equal(Buffer.from(ok.json.body, "base64").toString("utf8"), "parsed");
    assert.equal(ok.headers["cache-control"], "no-store");

    const broken = await callHandler({
      get body() {
        throw new Error("Invalid JSON");
      },
    });
    assert.deepEqual([broken.status, broken.json], [400, { error: "request is not valid JSON" }]);
  });

  test("refuses anything but an authorized post of a plain https address", async () => {
    assert.equal((await callRelay(null, { method: "GET" })).status, 405);
    assert.equal((await callRelay({ url: "https://shop.example/" }, { secret: "" })).status, 401);
    assert.equal((await callRelay({ url: "http://shop.example/" })).status, 400);
    assert.equal((await callRelay({ url: "https://shop.example:8443/" })).status, 400);
    assert.equal((await callRelay({ url: "https://user:pass@shop.example/" })).status, 400);
    assert.equal((await callRelay({ url: "https://shop.example/", method: "DELETE" })).status, 400);
    assert.equal((await callRelay({ url: "https://shop.example/", body: "a=1" })).status, 400);
    assert.deepEqual(await callRelay({ url: "https://127.0.0.1/" }), { status: 403, json: { error: "host is not allowed" } });
    assert.equal(upstreamRequests.length, 0);
  });
});
