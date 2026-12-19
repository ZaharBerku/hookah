import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";
import zlib from "node:zlib";

const require = createRequire(import.meta.url);
const { DEFAULTS, createHttpClient, HttpError } = require("../src/supplier-watch/http.js");
const { httpsGet } = require("../src/net/https-get.js");

const PUBLIC = [{ address: "93.184.216.34", family: 4 }];
const publicLookup = (host, options, callback) => callback(null, PUBLIC);

const html = (body = "<html>ok</html>", { status = 200, headers = {} } = {}) => ({
  status,
  headers: { "content-type": "text/html; charset=utf-8", ...headers },
  body: status >= 200 && status < 300 ? Buffer.from(body) : null,
});

const setup = ({ responses = [], lookup = publicLookup, ...options } = {}) => {
  const calls = [];
  const sleeps = [];
  let clock = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const queue = [...responses];
  const request = async (url, init) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    calls.push({ url: url.href, init, at: clock });
    try {
      await new Promise((resolve) => setImmediate(resolve));
      const next = queue.length > 1 ? queue.shift() : queue[0];
      return typeof next === "function" ? await next(url, init) : next ?? html();
    } finally {
      inFlight -= 1;
    }
  };
  const client = createHttpClient({
    request,
    lookup,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    ...options,
  });
  return {
    client,
    calls,
    sleeps,
    advance: (ms) => {
      clock += ms;
    },
    maxInFlight: () => maxInFlight,
  };
};

describe("supplier watch HTTP client", () => {
  test("runs requests one at a time with the configured delay between them", async () => {
    const { client, calls, sleeps, maxInFlight } = setup({ delayMs: 1000 });
    const results = await Promise.all(
      ["https://shop.example/a", "https://shop.example/b", "https://shop.example/c"].map((url) => client.fetchText(url))
    );
    assert.deepEqual(
      calls.map(({ url }) => url),
      ["https://shop.example/a", "https://shop.example/b", "https://shop.example/c"]
    );
    assert.deepEqual(sleeps, [1000, 1000]);
    assert.deepEqual(
      calls.map(({ at }) => at),
      [0, 1000, 2000]
    );
    assert.equal(maxInFlight(), 1);
    assert.deepEqual(results[0], { url: "https://shop.example/a", status: 200, text: "<html>ok</html>" });
  });

  test("shares the request delay between guest and dealer sessions without sharing cookies", async () => {
    const rateLimit = { queue: Promise.resolve(), lastFinishedAt: null };
    let clock = 0;
    const calls = [];
    const options = {
      rateLimit,
      delayMs: 1000,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
      request: async (url, { headers }) => {
        calls.push([url.pathname, clock, headers.Cookie]);
        return html("ok", { headers: { "set-cookie": ["session=dealer; Path=/"] } });
      },
    };
    const guest = createHttpClient(options);
    const dealer = createHttpClient({ ...options, cookies: true });
    await guest.fetchText("https://shop.example/listing/");
    await dealer.fetchText("https://shop.example/login/");
    await guest.fetchText("https://shop.example/item/");
    await dealer.fetchText("https://shop.example/listing/");

    assert.deepEqual(calls, [
      ["/listing/", 0, undefined],
      ["/login/", 1000, undefined],
      ["/item/", 2000, undefined],
      ["/listing/", 3000, "session=dealer"],
    ]);
  });

  test("counts the delay from the end of the previous request and accepts a per-call delay", async () => {
    const { client, sleeps, advance } = setup({ delayMs: 1000 });
    await client.fetchText("https://shop.example/a");
    advance(400);
    await client.fetchText("https://shop.example/b");
    advance(5000);
    await client.fetchText("https://shop.example/c");
    await client.fetchText("https://shop.example/d", { delayMs: 250 });
    assert.deepEqual(sleeps, [600, 250]);
  });

  test("sends a browser user agent, asks for compressed bodies and passes the guarded lookup", async () => {
    const { client, calls } = setup();
    await client.fetchText("https://shop.example/a");
    assert.match(calls[0].init.headers["User-Agent"], /^Mozilla\/5\.0 .*Chrome/);
    assert.equal(calls[0].init.headers["Accept-Encoding"], "gzip, deflate, br");
    assert.equal(calls[0].init.decompress, true);
    assert.equal(typeof calls[0].init.lookup, "function");
    assert.ok(calls[0].init.signal instanceof AbortSignal);
  });

  test("retries server errors and rate limits with growing pauses, then succeeds", async () => {
    const { client, calls, sleeps } = setup({
      delayMs: 1000,
      responses: [html("busy", { status: 503 }), html("slow down", { status: 429 }), html("<p>fine</p>")],
    });
    const result = await client.fetchText("https://shop.example/a");
    assert.equal(result.text, "<p>fine</p>");
    assert.equal(calls.length, 3);
    assert.deepEqual(sleeps, [2000, 4000]);
  });

  test("gives up after the configured number of retries", async () => {
    const { client, calls } = setup({ retries: 2, responses: [html("down", { status: 502 })] });
    await assert.rejects(client.fetchText("https://shop.example/a"), (error) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.status, 502);
      return true;
    });
    assert.equal(calls.length, 3);
  });

  test("does not retry a missing page and reports its status", async () => {
    const { client, calls } = setup({ responses: [html("nope", { status: 404 })] });
    await assert.rejects(client.fetchText("https://shop.example/gone/"), (error) => error.status === 404);
    assert.equal(calls.length, 1);
  });

  test("retries network failures", async () => {
    const { client, calls } = setup({
      responses: [
        () => {
          throw Object.assign(new Error("connect ECONNREFUSED 93.184.216.34:443"), { code: "ECONNREFUSED" });
        },
        html("<p>back</p>"),
      ],
    });
    assert.equal((await client.fetchText("https://shop.example/a")).text, "<p>back</p>");
    assert.equal(calls.length, 2);
  });

  test("a connection cut while the body is read is retried and reported with the URL", async () => {
    const cut = () => {
      throw Object.assign(new Error("aborted"), { code: "ECONNRESET" });
    };
    const recovered = setup({ responses: [cut, html("<p>whole</p>")] });
    assert.equal((await recovered.client.fetchText("https://shop.example/a")).text, "<p>whole</p>");
    assert.equal(recovered.calls.length, 2);

    const broken = setup({ retries: 1, responses: [cut] });
    await assert.rejects(broken.client.fetchText("https://shop.example/b"), (error) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.url, "https://shop.example/b");
      assert.match(error.message, /network error: ECONNRESET \(https:\/\/shop\.example\/b\)/);
      return true;
    });
    assert.equal(broken.calls.length, 2);
  });

  test("retries wait at least the minimum backoff even without a request delay", async () => {
    const { client, sleeps } = setup({
      delayMs: 0,
      responses: [html("busy", { status: 502 }), html("busy", { status: 502 }), html("<p>fine</p>")],
    });
    await client.fetchText("https://shop.example/a");
    assert.deepEqual(sleeps, [2000, 4000]);
    assert.equal(DEFAULTS.minRetryDelayMs, 1000);
  });

  test("honours Retry-After on 429 and 503 up to a cap", async () => {
    const seconds = setup({
      responses: [html("", { status: 429, headers: { "retry-after": "7" } }), html("<p>ok</p>")],
    });
    await seconds.client.fetchText("https://shop.example/a");
    assert.deepEqual(seconds.sleeps, [7000]);

    const capped = setup({
      maxRetryAfterMs: 30_000,
      responses: [html("", { status: 503, headers: { "retry-after": "3600" } }), html("<p>ok</p>")],
    });
    await capped.client.fetchText("https://shop.example/a");
    assert.deepEqual(capped.sleeps, [30_000]);

    const dated = setup({
      responses: [html("", { status: 503, headers: { "retry-after": new Date(12_000).toUTCString() } }), html("<p>ok</p>")],
    });
    await dated.client.fetchText("https://shop.example/a");
    assert.deepEqual(dated.sleeps, [12_000]);

    const shorter = setup({
      responses: [html("", { status: 429, headers: { "retry-after": "0" } }), html("<p>ok</p>")],
    });
    await shorter.client.fetchText("https://shop.example/a");
    assert.deepEqual(shorter.sleeps, [2000]);

    const ignored = setup({
      responses: [html("", { status: 500, headers: { "retry-after": "9" } }), html("<p>ok</p>")],
    });
    await ignored.client.fetchText("https://shop.example/a");
    assert.deepEqual(ignored.sleeps, [2000]);
  });

  test("undefined options fall back to the defaults", async () => {
    const { client, sleeps } = setup({
      delayMs: undefined,
      retries: undefined,
      timeoutMs: undefined,
      maxBytes: undefined,
      maxRedirects: undefined,
      responses: [html("busy", { status: 503 }), html("<p>a</p>")],
    });
    await client.fetchText("https://shop.example/a");
    await client.fetchText("https://shop.example/b", { delayMs: undefined });
    assert.deepEqual(sleeps, [2000, 1000]);
  });

  test("aborts a request that takes longer than the timeout", async () => {
    const hang = (url, { signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError", code: "ABORT_ERR" })));
      });
    const { client, calls } = setup({ timeoutMs: 20, retries: 1, responses: [hang] });
    await assert.rejects(client.fetchText("https://shop.example/slow"), /timed out after 20 ms/);
    assert.equal(calls.length, 2);
  });

  test("accepts only https URLs, also after a redirect", async () => {
    const { client, calls } = setup({
      responses: [html("", { status: 301, headers: { location: "http://shop.example/plain" } })],
    });
    await assert.rejects(client.fetchText("http://shop.example/a"), /only https/);
    await assert.rejects(client.fetchText("ftp://shop.example/a"), /only https/);
    assert.equal(calls.length, 0);
    await assert.rejects(client.fetchText("https://shop.example/a"), /only https/);
    assert.equal(calls.length, 1);
  });

  test("refuses private and local address literals before any request", async () => {
    const { client, calls } = setup();
    await assert.rejects(client.fetchText("https://127.0.0.1/a"), /private or local/);
    await assert.rejects(client.fetchText("https://[::1]/a"), /private or local/);
    await assert.rejects(client.fetchText("https://169.254.169.254/latest"), /private or local/);
    assert.equal(calls.length, 0);
  });

  test("refuses URLs with credentials, also in a redirect, without repeating them", async () => {
    const { client, calls } = setup({
      responses: [html("", { status: 302, headers: { location: "https://admin:hunter2@shop.example/b" } })],
    });
    for (const url of ["https://user:secret@shop.example/a", "https://user@shop.example/a", "https://:secret@shop.example/a"]) {
      await assert.rejects(client.fetchText(url), (error) => {
        assert.match(error.message, /credentials are not accepted/);
        assert.doesNotMatch(error.message, /secret|user/);
        return true;
      });
    }
    assert.equal(calls.length, 0);
    await assert.rejects(client.fetchText("https://shop.example/a"), (error) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.status, 302);
      assert.match(error.message, /redirect refused: URLs with credentials are not accepted \(https:\/\/shop\.example\/a\)/);
      assert.doesNotMatch(`${error.message} ${error.url}`, /admin|hunter2/);
      return true;
    });
    assert.equal(calls.length, 1);
  });

  test("refuses a redirect to a private address and follows a public one", async () => {
    const { client, calls } = setup({
      responses: [
        html("", { status: 302, headers: { location: "https://10.1.2.3/admin" } }),
        html("", { status: 301, headers: { location: "/moved/" } }),
        html("<p>moved</p>"),
      ],
    });
    await assert.rejects(client.fetchText("https://shop.example/a"), /private or local/);
    assert.equal(calls.length, 1);
    const moved = await client.fetchText("https://shop.example/old/");
    assert.equal(moved.url, "https://shop.example/moved/");
    assert.equal(moved.text, "<p>moved</p>");
  });

  test("stops after too many redirects", async () => {
    const { client, calls } = setup({
      maxRedirects: 2,
      responses: [html("", { status: 302, headers: { location: "/again" } })],
    });
    await assert.rejects(client.fetchText("https://shop.example/a"), { code: "REDIRECT_LIMIT", status: 302 });
    assert.equal(calls.length, 3);
  });

  test("decodes the body with the charset the server declares", async () => {
    const bytes = Buffer.from([0xca, 0xe0, 0xeb, 0xfc, 0xff, 0xed]);
    const { client } = setup({
      responses: [{ status: 200, headers: { "content-type": "text/html; charset=windows-1251" }, body: bytes }],
    });
    assert.equal((await client.fetchText("https://shop.example/a")).text, "Кальян");
  });

  test("a failed request does not block the ones queued after it", async () => {
    const { client, calls } = setup({ responses: [html("", { status: 404 }), html("<p>next</p>")] });
    const first = client.fetchText("https://shop.example/a");
    const second = client.fetchText("https://shop.example/b");
    await assert.rejects(first, /HTTP 404/);
    assert.equal((await second).text, "<p>next</p>");
    assert.equal(calls.length, 2);
  });
});

describe("supplier watch HTTP client with a cookie session", () => {
  test("posts a form, follows the redirect as a GET and sends the session cookies on later requests", async () => {
    const { client, calls } = setup({
      cookies: true,
      delayMs: 0,
      responses: [
        (url) =>
          url.pathname === "/login"
            ? html("", { status: 302, headers: { location: "/account", "set-cookie": ["session=abc; Path=/; HttpOnly", "lang=uk"] } })
            : html("<p>account</p>"),
      ],
    });
    const login = await client.fetchText("https://shop.example/login", { form: { email: "dealer@example.com", password: "p&ss" } });
    assert.deepEqual([login.url, login.text], ["https://shop.example/account", "<p>account</p>"]);
    await client.fetchText("https://shop.example/list");
    await client.fetchText("https://other.example/list");

    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.body, "email=dealer%40example.com&password=p%26ss");
    assert.equal(calls[0].init.headers["Content-Type"], "application/x-www-form-urlencoded");
    assert.equal(calls[0].init.headers.Cookie, undefined);
    assert.equal(calls[1].init.method, undefined);
    assert.equal(calls[1].init.body, undefined);
    assert.equal(calls[1].init.headers.Cookie, "session=abc; lang=uk");
    assert.equal(calls[2].init.headers.Cookie, "session=abc; lang=uk");
    assert.equal(calls[3].init.headers.Cookie, undefined, "cookies stay with their host");
  });

  test("a 307 or 308 after a form post never re-sends the form, on the same host or another one", async () => {
    for (const [status, location] of [
      [307, "/account"],
      [308, "https://elsewhere.example/collect"],
    ]) {
      const { client, calls } = setup({
        cookies: true,
        delayMs: 0,
        responses: [(url) => (url.pathname === "/login" ? html("", { status, headers: { location } }) : html("<p>done</p>"))],
      });
      await client.fetchText("https://shop.example/login", { form: { email: "dealer@example.com", password: "secret-pass" } });
      assert.equal(calls.length, 2);
      assert.equal(calls[1].url, new URL(location, "https://shop.example/login").href);
      assert.equal(calls[1].init.method, undefined);
      assert.equal(calls[1].init.body, undefined);
      assert.equal(calls[1].init.headers["Content-Type"], undefined);
      assert.doesNotMatch(JSON.stringify(calls[1].init), /dealer@example\.com|secret-pass/);
    }
  });

  test("a cookie with an Expires date in the past is dropped", async () => {
    const { client, calls } = setup({
      cookies: true,
      delayMs: 0,
      responses: [
        html("", { headers: { "set-cookie": ["session=abc; Expires=Wed, 01 Jan 2200 00:00:00 GMT", "lang=uk"] } }),
        html("", { headers: { "set-cookie": "lang=uk; Expires=Thu, 01 Jan 1970 00:00:00 GMT" } }),
        html(),
      ],
    });
    for (const path of ["a", "b", "c"]) await client.fetchText(`https://shop.example/${path}`);
    assert.equal(calls[1].init.headers.Cookie, "session=abc; lang=uk");
    assert.equal(calls[2].init.headers.Cookie, "session=abc");
  });

  test("an expired cookie is dropped and a client without a session sends no cookies", async () => {
    const { client, calls } = setup({
      cookies: true,
      delayMs: 0,
      responses: [
        html("", { headers: { "set-cookie": ["session=abc", "lang=uk"] } }),
        html("", { headers: { "set-cookie": "session=; Max-Age=0" } }),
        html(),
      ],
    });
    for (const path of ["a", "b", "c"]) await client.fetchText(`https://shop.example/${path}`);
    assert.equal(calls[2].init.headers.Cookie, "lang=uk");

    const plain = setup({ delayMs: 0, responses: [html("", { headers: { "set-cookie": "session=abc" } })] });
    await plain.client.fetchText("https://shop.example/a");
    await plain.client.fetchText("https://shop.example/b");
    assert.equal(plain.calls[1].init.headers.Cookie, undefined);
  });

  test("a failed login names the URL but never the form values", async () => {
    const { client } = setup({ cookies: true, delayMs: 0, retries: 0, responses: [html("", { status: 500 })] });
    await assert.rejects(client.fetchText("https://shop.example/login", { form: { email: "dealer@example.com", password: "secret-pass" } }), (error) => {
      assert.ok(error instanceof HttpError);
      assert.doesNotMatch(error.message, /dealer@example\.com|secret-pass/);
      assert.match(error.message, /HTTP 500 \(https:\/\/shop\.example\/login\)/);
      return true;
    });
  });
});

describe("supplier watch HTTP client on the real transport", () => {
  const client = (lookup, options = {}) => {
    const sleeps = [];
    const instance = createHttpClient({ lookup, sleep: async (ms) => sleeps.push(ms), ...options });
    return { fetchText: instance.fetchText, sleeps };
  };

  test("checks the host when the socket connects and resolves it once per attempt", async () => {
    const hosts = [];
    const { fetchText } = client((host, options, callback) => {
      hosts.push(host);
      callback(null, [{ address: "10.0.0.5", family: 4 }]);
    });
    await assert.rejects(fetchText("https://intranet.example/a"), (error) => {
      assert.ok(error instanceof HttpError);
      assert.match(error.message, /private or local address \(https:\/\/intranet\.example\/a\)/);
      assert.equal(error.retryable, false);
      return true;
    });
    assert.deepEqual(hosts, ["intranet.example"]);
  });

  test("a DNS failure is an HttpError with the URL; a temporary one is retried", async () => {
    const missing = client((host, options, callback) =>
      callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" }))
    );
    await assert.rejects(missing.fetchText("https://nowhere.example/a"), (error) => {
      assert.ok(error instanceof HttpError);
      assert.equal(error.url, "https://nowhere.example/a");
      assert.match(error.message, /DNS lookup failed: ENOTFOUND \(https:\/\/nowhere\.example\/a\)/);
      return true;
    });
    assert.deepEqual(missing.sleeps, []);

    let lookups = 0;
    const flaky = client(
      (host, options, callback) => {
        lookups += 1;
        callback(Object.assign(new Error(`getaddrinfo EAI_AGAIN ${host}`), { code: "EAI_AGAIN" }));
      },
      { retries: 1, delayMs: 0 }
    );
    await assert.rejects(flaky.fetchText("https://flaky.example/a"), (error) => error instanceof HttpError && error.retryable);
    assert.equal(lookups, 2);
    assert.deepEqual(flaky.sleeps, [2000]);
  });
});

describe("HTTPS GET transport", () => {
  let server;
  let base;
  const routes = new Map();

  before(async () => {
    server = http.createServer((req, res) => {
      const route = routes.get(req.url);
      if (route) route(req, res);
      else res.writeHead(404).end();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  const tooLarge = () => new Error("too large");
  const get = (path, options = {}) =>
    httpsGet(new URL(path, base), { get: http.get, maxBytes: 1000, tooLarge, ...options });

  test("decodes gzip, deflate and brotli bodies when asked", async () => {
    const text = "<p>Кальян</p>".repeat(20);
    const encoders = { gzip: zlib.gzipSync, deflate: zlib.deflateSync, br: zlib.brotliCompressSync };
    for (const [encoding, encode] of Object.entries(encoders)) {
      routes.set(`/${encoding}`, (req, res) => res.writeHead(200, { "content-encoding": encoding }).end(encode(text)));
      const { status, body } = await get(`/${encoding}`, { decompress: true });
      assert.equal(status, 200);
      assert.equal(body.toString("utf8"), text, encoding);
    }
    const raw = await get("/gzip");
    assert.notEqual(raw.body.toString("utf8"), text);
  });

  test("sends a request body with POST", async () => {
    routes.set("/post", (req, res) => {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => res.writeHead(200).end(`${req.method} ${Buffer.concat(chunks).toString("utf8")}`));
    });
    const { status, body } = await get("/post", { send: http.request, method: "POST", body: "email=a%40b.c" });
    assert.equal(status, 200);
    assert.equal(body.toString("utf8"), "POST email=a%40b.c");
  });

  test("returns the headers of a redirect or an error without reading the body", async () => {
    routes.set("/moved", (req, res) => res.writeHead(301, { location: "/there" }).end("moved"));
    const moved = await get("/moved");
    assert.deepEqual([moved.status, moved.headers.location, moved.body], [301, "/there", null]);
  });

  test("closes the connection of an error response with an endless body", async () => {
    let closed;
    const connectionClosed = new Promise((resolve) => {
      closed = resolve;
    });
    routes.set("/endless-error", (req, res) => {
      res.writeHead(500);
      const timer = setInterval(() => res.write("x".repeat(1024)), 5);
      res.on("close", () => {
        clearInterval(timer);
        closed(true);
      });
    });
    const failed = await get("/endless-error");
    assert.deepEqual([failed.status, failed.body], [500, null]);
    const outcome = await Promise.race([connectionClosed, new Promise((resolve) => setTimeout(() => resolve(false), 2000))]);
    assert.equal(outcome, true, "the body is not drained forever");
  });

  test("caps the declared, streamed and decoded size", async () => {
    routes.set("/declared", (req, res) => res.writeHead(200, { "content-length": "5000" }).end("x".repeat(5000)));
    routes.set("/streamed", (req, res) => {
      res.writeHead(200);
      res.end("y".repeat(5000));
    });
    routes.set("/bomb", (req, res) => res.writeHead(200, { "content-encoding": "gzip" }).end(zlib.gzipSync("z".repeat(50_000))));
    await assert.rejects(get("/declared"), /too large/);
    await assert.rejects(get("/streamed"), /too large/);
    await assert.rejects(get("/bomb", { decompress: true }), /too large/);
  });

  test("rejects a body cut off by the server instead of returning part of it", async () => {
    routes.set("/cut", (req, res) => {
      res.writeHead(200, { "content-length": "900" });
      res.write("partial");
      setImmediate(() => res.socket.destroy());
    });
    await assert.rejects(get("/cut"), (error) => {
      assert.ok(["ECONNRESET", "ERR_STREAM_PREMATURE_CLOSE"].includes(error.code), `${error.code} ${error.message}`);
      return true;
    });
    routes.set("/cut-gzip", (req, res) => {
      const packed = zlib.gzipSync("w".repeat(800));
      res.writeHead(200, { "content-encoding": "gzip", "content-length": String(packed.length) });
      res.write(packed.subarray(0, 10));
      setImmediate(() => res.socket.destroy());
    });
    await assert.rejects(get("/cut-gzip", { decompress: true }));
  });

  test("the supplier client retries a cut body and then succeeds", async () => {
    let served = 0;
    routes.set("/flaky", (req, res) => {
      served += 1;
      if (served === 1) {
        res.writeHead(200, { "content-length": "900" });
        res.write("partial");
        setImmediate(() => res.socket.destroy());
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<p>whole</p>");
    });
    const toLocal = (url, init) => httpsGet(new URL(url.pathname, base), { ...init, get: http.get });
    const { fetchText } = createHttpClient({ request: toLocal, sleep: async () => {} });
    const result = await fetchText("https://shop.example/flaky");
    assert.equal(result.text, "<p>whole</p>");
    assert.equal(served, 2);
  });
});
