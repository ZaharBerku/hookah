import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { createHttpClient, HttpError } = require("../src/supplier-watch/http.js");

const PUBLIC = [{ address: "93.184.216.34", family: 4 }];
const publicLookup = (host, options, callback) => callback(null, PUBLIC);

const html = (body = "<html>ok</html>", init = {}) =>
  new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" }, ...init });

const setup = ({ responses = [], lookup = publicLookup, ...options } = {}) => {
  const calls = [];
  const sleeps = [];
  let clock = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const queue = [...responses];
  const fetch = async (url, init) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    calls.push({ url, init, at: clock });
    try {
      await new Promise((resolve) => setImmediate(resolve));
      const next = queue.length > 1 ? queue.shift() : queue[0];
      return typeof next === "function" ? await next(url, init) : next ?? html();
    } finally {
      inFlight -= 1;
    }
  };
  const client = createHttpClient({
    fetch,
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

  test("sends a browser user agent and does not follow redirects blindly", async () => {
    const { client, calls } = setup();
    await client.fetchText("https://shop.example/a");
    assert.match(calls[0].init.headers["User-Agent"], /^Mozilla\/5\.0 .*Chrome/);
    assert.equal(calls[0].init.redirect, "manual");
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
          throw new TypeError("fetch failed", { cause: new Error("ECONNRESET") });
        },
        html("<p>back</p>"),
      ],
    });
    assert.equal((await client.fetchText("https://shop.example/a")).text, "<p>back</p>");
    assert.equal(calls.length, 2);
  });

  test("aborts a request that takes longer than the timeout", async () => {
    const hang = (url, { signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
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

  test("refuses private and local addresses before connecting", async () => {
    const { client, calls } = setup({
      lookup: (host, options, callback) =>
        callback(null, host === "intranet.example" ? [{ address: "10.0.0.5", family: 4 }] : PUBLIC),
    });
    await assert.rejects(client.fetchText("https://127.0.0.1/a"), /private or local/);
    await assert.rejects(client.fetchText("https://[::1]/a"), /private or local/);
    await assert.rejects(client.fetchText("https://169.254.169.254/latest"), /private or local/);
    await assert.rejects(client.fetchText("https://intranet.example/a"), /private or local/);
    assert.equal(calls.length, 0);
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
    await assert.rejects(client.fetchText("https://shop.example/a"), /too many redirects/);
    assert.equal(calls.length, 3);
  });

  test("caps the response size, declared or streamed", async () => {
    const declared = setup({
      maxBytes: 100,
      responses: [html("x".repeat(10), { headers: { "content-length": "5000" } })],
    });
    await assert.rejects(declared.client.fetchText("https://shop.example/a"), /larger than 100 bytes/);

    const stream = () =>
      new ReadableStream({
        pull(controller) {
          controller.enqueue(new TextEncoder().encode("y".repeat(64)));
        },
      });
    const streamed = setup({ maxBytes: 100, responses: [() => new Response(stream())] });
    await assert.rejects(streamed.client.fetchText("https://shop.example/a"), /larger than 100 bytes/);
    assert.equal(streamed.calls.length, 1);
  });

  test("decodes the body with the charset the server declares", async () => {
    const bytes = new Uint8Array([0xca, 0xe0, 0xeb, 0xfc, 0xff, 0xed]);
    const { client } = setup({
      responses: [new Response(bytes, { headers: { "content-type": "text/html; charset=windows-1251" } })],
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
