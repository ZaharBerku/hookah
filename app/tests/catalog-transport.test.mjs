import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";

import {
  STATE_PATH,
  createCatalogState,
  createIncrementalCache
} from "./support/catalog-state.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { gql } = appRequire("@apollo/client");
const { print } = appRequire("graphql");
const { NextRequest } = appRequire("next/server");
const QUERY = gql`
  query Brand($slug: String!) {
    brand(slug: $slug) {
      name
    }
  }
`;
const variables = { slug: "fixture" };
const data = { brand: { name: "Fixture" } };

async function fixture(t) {
  const calls = [];
  const events = new EventEmitter();
  const catalog = createCatalogState();
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.url === STATE_PATH) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(catalog.get()));
      return;
    }
    const closed = once(res, "close");
    res.setHeader("content-type", "application/json");
    res.write("{");
    calls.push({
      url: req.url,
      body: JSON.parse(raw),
      headers: req.headers,
      closed,
      finish: (result = data) =>
        res.end(JSON.stringify({ data: result }).slice(1))
    });
    events.emit("arrival");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const previous = {
    STRAPI_URL: process.env.STRAPI_URL,
    API_TOKEN: process.env.API_TOKEN
  };
  process.env.STRAPI_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.API_TOKEN = "local-catalog-token";
  const previousCache = globalThis.__incrementalCache;
  globalThis.__incrementalCache = createIncrementalCache();
  t.after(async () => {
    globalThis.__incrementalCache = previousCache;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  });
  return {
    calls,
    async arrival(index) {
      while (!calls[index]) await once(events, "arrival");
      return calls[index];
    }
  };
}

const frontend = () =>
  createLoader({
    "@/utils/helpers": { getLocale: ({ locale }) => locale },
    "@/utils/helpers/getClientIp": { getClientIp: () => "127.0.0.1" },
    "next/cache": { unstable_cache: (read) => read }
  });

test("discount and cart reads use reserved capacity for bounded checkout requests", async (t) => {
  const origin = await fixture(t);
  const load = frontend();
  const { CHECK_PROMOCODE } = load(join(src, "query/promocode.ts"));
  const { GET_PRODUCTS_BY_COMPOSITE_ID_QUERY } = load(
    join(src, "query/schema.ts")
  );
  const { POST } = load(join(src, "app/api/graphql/route.ts"));
  const cases = [
    [CHECK_PROMOCODE, { name: "SPRING" }, "checkout"],
    [
      GET_PRODUCTS_BY_COMPOSITE_ID_QUERY,
      { locale: "uk", compositeIds: ["1-cup"] },
      "checkout"
    ],
    [
      GET_PRODUCTS_BY_COMPOSITE_ID_QUERY,
      {
        locale: "uk",
        compositeIds: Array.from({ length: 21 }, (_, i) => String(i))
      },
      "catalog"
    ]
  ];
  for (const [index, [document, variables, lane]] of cases.entries()) {
    const response = POST(
      new NextRequest("http://localhost/api/graphql", {
        method: "POST",
        body: JSON.stringify({ query: print(document), variables })
      })
    );
    const call = await origin.arrival(index);
    call.finish();
    assert.equal((await response).status, 200);
    assert.equal(call.url, "/graphql?storefront=" + lane);
  }
});

test(
  "Apollo shares a read, keeps it for remaining callers and aborts the HTTP body when the last caller leaves",
  { timeout: 5000 },
  async (t) => {
    const origin = await fixture(t);
    const { fetchCatalogData } = frontend()(join(src, "lib/server.tsx"));
    const first = new AbortController();
    const second = new AbortController();
    const abandoned = fetchCatalogData(QUERY, variables, first.signal);
    const remaining = fetchCatalogData(QUERY, variables, second.signal);
    const shared = fetchCatalogData(QUERY, variables);
    const call = await origin.arrival(0);
    assert.equal(call.url, "/graphql?storefront=catalog");
    first.abort();
    await assert.rejects(abandoned, { name: "AbortError" });
    call.finish();
    assert.deepEqual(await Promise.all([shared, remaining]), [data, data]);
    assert.equal(origin.calls.length, 1);

    const last = new AbortController();
    const only = fetchCatalogData(QUERY, variables, last.signal);
    const active = await origin.arrival(1);
    last.abort();
    await assert.rejects(only, { name: "AbortError" });
    await active.closed;
    const retry = fetchCatalogData(QUERY, variables);
    (await origin.arrival(2)).finish();
    assert.deepEqual(await retry, data);
  }
);

test(
  "the product path deadline closes a partly delivered Strapi body",
  { timeout: 9000 },
  async (t) => {
    const origin = await fixture(t);
    const { findProductPath } = frontend()(join(src, "lib/productRoute.ts"));
    const path = findProductPath("uk", "1-fixture");
    const active = await origin.arrival(0);
    assert.equal(active.body.operationName, "GetProductRoute");
    await assert.rejects(path, /did not answer the product route lookup/);
    await active.closed;
  }
);

test(
  "internal path requests cancel only the reads that lose their last caller",
  { timeout: 5000 },
  async (t) => {
    const origin = await fixture(t);
    const load = frontend();
    const product = load(
      join(src, "app/api/product-path/[locale]/[compositeId]/route.ts")
    );
    const article = load(
      join(src, "app/api/article-path/[locale]/[slug]/route.ts")
    );
    const request = (signal) =>
      new Request("http://localhost/fixture", { signal });
    const lookup = (signal) =>
      product.GET(request(signal), {
        params: { locale: "uk", compositeId: "1-fixture" }
      });

    const first = new AbortController();
    const shared = lookup(first.signal);
    const remaining = lookup();
    const started = await origin.arrival(0);
    first.abort();
    assert.equal((await shared).status, 503);
    started.finish({
      products: { data: [], meta: { pagination: { total: 0 } } }
    });
    assert.deepEqual(await (await remaining).json(), { path: null });
    assert.equal(origin.calls.length, 1);

    const last = new AbortController();
    const pending = lookup(last.signal);
    const only = await origin.arrival(1);
    last.abort();
    assert.equal((await pending).status, 503);
    await only.closed;

    const reader = new AbortController();
    const redirect = article.GET(request(reader.signal), {
      params: { locale: "uk", slug: "fixture" }
    });
    const articleRead = await origin.arrival(2);
    reader.abort();
    assert.equal((await redirect).status, 503);
    await articleRead.closed;
  }
);

test(
  "independent proxy and SSR clients bound real reads through their response bodies",
  { timeout: 5000 },
  async (t) => {
    const origin = await fixture(t);
    const first = frontend();
    const second = frontend();
    const { GET_TOP_PRODUCTS_QUERY } = first(join(src, "query/schema.ts"));
    const { POST } = first(join(src, "app/api/graphql/route.ts"));
    const { ApolloWrapper } = second(join(src, "lib/client.tsx"));
    const deadlines = [];
    t.mock.method(AbortSignal, "timeout", (ms) => {
      assert.equal(ms, 20_000);
      const controller = new AbortController();
      deadlines.push(controller);
      return controller.signal;
    });

    const downstream = new AbortController();
    const proxy = POST(
      new NextRequest("http://localhost/api/graphql", {
        method: "POST",
        headers: {
          authorization: "Bearer unrelated",
          "x-priority": "checkout"
        },
        body: JSON.stringify({
          query: print(GET_TOP_PRODUCTS_QUERY),
          variables: { locale: "uk", pageSize: 48 },
          operationName: "GetOrderProducts"
        }),
        signal: downstream.signal
      })
    );
    const fromProxy = await origin.arrival(0);
    downstream.abort();
    assert.equal((await proxy).status, 502);
    await fromProxy.closed;

    const ssr = ApolloWrapper({ children: null }).props.makeClient();
    const render = ssr.query({ query: QUERY, variables });
    const fromSsr = await origin.arrival(1);
    deadlines.at(-1).abort(new Error("Catalog deadline"));
    await assert.rejects(render);
    await fromSsr.closed;
    assert.equal(deadlines.length, 2);
    for (const call of origin.calls) {
      assert.equal(call.url, "/graphql?storefront=catalog");
      assert.equal(call.headers.authorization, "Bearer local-catalog-token");
      assert.equal(call.headers["x-priority"], undefined);
    }
  }
);

const S3 = "https://strapi-hookah-images.s3.us-east-1.amazonaws.com";
const storedFile = (key, width, mime = "image/webp") => ({
  ext: mime === "image/avif" ? ".avif" : ".webp",
  url: `${S3}/${key}_wing_abc.webp`,
  etag: "a2073c71cd9a153204045ec7d0898a19",
  hash: `${key}_wing_abc`,
  mime,
  name: `${key}_wing.webp`,
  path: null,
  size: 12.5,
  width,
  height: width,
  sizeInBytes: 12500
});
const productWithImage = {
  products: {
    data: [
      {
        attributes: {
          name: "Wing",
          previewImage: {
            data: {
              attributes: {
                url: `${S3}/wing_abc.webp`,
                width: 1600,
                formats: {
                  w400: storedFile("w400", 400),
                  w400_avif: storedFile("w400_avif", 400, "image/avif")
                }
              }
            }
          }
        }
      }
    ]
  }
};
const compactFormats = {
  w400: {
    url: `${S3}/w400_wing_abc.webp`,
    width: 400,
    size: 12.5,
    mime: "image/webp"
  },
  w400_avif: {
    url: `${S3}/w400_avif_wing_abc.webp`,
    width: 400,
    size: 12.5,
    mime: "image/avif"
  }
};
const formatsOf = (data) =>
  data.products.data[0].attributes.previewImage.data.attributes.formats;

test("server reads keep only the stored-file fields the image helpers read", async (t) => {
  const origin = await fixture(t);
  const { fetchCatalogData } = frontend()(join(src, "lib/server.tsx"));
  const read = fetchCatalogData(QUERY, variables);
  (await origin.arrival(0)).finish(productWithImage);
  assert.deepEqual(formatsOf(await read), compactFormats);
});

test("server-rendered client components get the same trimmed stored files", async (t) => {
  const origin = await fixture(t);
  const { execute } = appRequire("@apollo/client");
  const { makeServerLink } = frontend()(join(src, "lib/client.tsx"));
  const result = new Promise((resolve, reject) =>
    execute(makeServerLink(), { query: QUERY, variables }).subscribe({
      next: resolve,
      error: reject
    })
  );
  const call = await origin.arrival(0);
  assert.equal(call.url, "/graphql?storefront=catalog");
  call.finish(productWithImage);
  assert.deepEqual(formatsOf((await result).data), compactFormats);
});

test("the browser proxy sends stored files without Strapi's bookkeeping fields", async (t) => {
  const origin = await fixture(t);
  const load = frontend();
  const { SEARCH_PRODUCTS_QUERY } = load(join(src, "query/schema.ts"));
  const { POST } = load(join(src, "app/api/graphql/route.ts"));
  const response = POST(
    new NextRequest("http://localhost/api/graphql", {
      method: "POST",
      body: JSON.stringify({
        query: print(SEARCH_PRODUCTS_QUERY),
        variables: { locale: "uk", name: "wing", limit: 10 }
      })
    })
  );
  (await origin.arrival(0)).finish(productWithImage);
  const body = await (await response).json();
  assert.deepEqual(formatsOf(body.data), compactFormats);
  assert.equal(body.data.products.data[0].attributes.name, "Wing");
});

// A clock that moves only when the transport waits or the source answers.
const busySource = (t, answers, { latencyMs = 0, random = () => 0.5 } = {}) => {
  let clock = 0;
  const calls = [];
  const sleeps = [];
  const deadline = new AbortController();
  const { createCatalogReadFetch } = frontend()(
    join(src, "lib/catalogTransport.ts")
  );
  t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  const read = createCatalogReadFetch({
    fetch: async (_input, init) => {
      calls.push({ at: clock, signal: init.signal, body: init.body });
      clock += latencyMs;
      const answer = answers[calls.length - 1];
      if (answer === "hang") {
        return new Promise((_, reject) =>
          init.signal.addEventListener("abort", () =>
            reject(init.signal.reason)
          )
        );
      }
      if (answer instanceof Error) throw answer;
      const [status, headers = {}] = answer;
      return new Response(JSON.stringify({ status, call: calls.length }), {
        status,
        headers
      });
    },
    now: () => clock,
    random,
    sleep: async (ms, signal) => {
      signal.throwIfAborted();
      sleeps.push(ms);
      clock += ms;
    }
  });
  return { read, calls, sleeps, deadline, now: () => clock };
};

const post = { method: "POST", body: '{"query":"{ brands { name } }"}' };

test("a busy catalog source is read again after its Retry-After with jitter, then answers", async (t) => {
  const source = busySource(t, [
    [503, { "retry-after": "2" }],
    [429],
    [503, { "retry-after": "120" }],
    [200]
  ]);
  const response = await source.read("http://cms/graphql", post);
  assert.equal(response.status, 200);
  assert.deepEqual(source.sleeps, [2500, 500, 5000]);
  assert.equal(source.calls.length, 4);
  assert.ok(source.calls.every(({ body }) => body === post.body));
});

test("a Retry-After given as a date is honoured against the injected clock", async (t) => {
  const source = busySource(t, [
    [503, { "retry-after": new Date(1000).toUTCString() }],
    [200]
  ]);
  assert.equal((await source.read("http://cms/graphql", post)).status, 200);
  assert.deepEqual(source.sleeps, [1250]);
});

test("a reset connection is read again; refusals, plain failures and server errors are not", async (t) => {
  const reset = new TypeError("fetch failed", {
    cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })
  });
  const retried = busySource(t, [reset, [200]]);
  assert.equal((await retried.read("http://cms/graphql", post)).status, 200);
  assert.deepEqual(retried.sleeps, [250]);

  for (const answer of [[400], [500], [502], [404]]) {
    const source = busySource(t, [answer, [200]]);
    assert.equal(
      (await source.read("http://cms/graphql", post)).status,
      answer[0]
    );
    assert.equal(source.calls.length, 1);
  }
  const plain = busySource(t, [new TypeError("fetch failed"), [200]]);
  await assert.rejects(plain.read("http://cms/graphql", post), {
    message: "fetch failed"
  });
  assert.equal(plain.calls.length, 1);
});

test("a busy answer is returned as is once the budget leaves no room for another read", async (t) => {
  const source = busySource(
    t,
    [[503, { "retry-after": "1" }], [503, { "retry-after": "1" }], [200]],
    { latencyMs: 500 }
  );
  const response = await source.read("http://cms/graphql", post, {
    budgetMs: 3000
  });
  assert.equal(response.status, 503);
  assert.equal(source.calls.length, 2);
  assert.deepEqual(source.sleeps, [1250]);
  assert.ok(source.now() <= 3000);
  assert.equal(response.headers.get("retry-after"), "1");
  assert.equal(await response.text(), '{"status":503,"call":2}');
});

test("a retry cut off by the read deadline ends as the busy answer before it", async (t) => {
  const source = busySource(t, [[503, { "retry-after": "1" }], "hang"]);
  const pending = source.read("http://cms/graphql", post);
  while (source.calls.length < 2) await new Promise(setImmediate);
  source.deadline.abort(new DOMException("timed out", "TimeoutError"));
  const response = await pending;
  assert.equal(response.status, 503);
  assert.equal(await response.text(), '{"status":503,"call":1}');
});

test("reads stop after a bounded number of attempts", async (t) => {
  const source = busySource(
    t,
    Array.from({ length: 10 }, () => [503])
  );
  const response = await source.read("http://cms/graphql", post);
  assert.equal(response.status, 503);
  assert.equal(source.calls.length, 8);
  assert.deepEqual(source.sleeps, [250, 500, 1000, 2000, 4000, 5000, 5000]);
  assert.ok(source.now() <= 20_000);
});

test("waits at the backoff cap keep their jitter and stay within the read budget", async (t) => {
  const rolls = [0, 1, 0.25, 0.75, 0, 1, 0.5, 0.5];
  const source = busySource(
    t,
    Array.from({ length: 10 }, () => [503, { "retry-after": "60" }]),
    { random: () => rolls.shift() }
  );
  const response = await source.read("http://cms/graphql", post);
  assert.equal(response.status, 503);
  assert.deepEqual(source.sleeps, [4000, 6000, 4500]);
  assert.equal(source.calls.length, 4);
  assert.ok(source.now() + 5500 + 500 > 20_000);
});

test("a caller that leaves during the wait ends the read without another request", async (t) => {
  const { createCatalogReadFetch } = frontend()(
    join(src, "lib/catalogTransport.ts")
  );
  const caller = new AbortController();
  let calls = 0;
  const read = createCatalogReadFetch({
    fetch: async (_input, init) => {
      calls++;
      assert.equal(init.signal.aborted, false);
      return new Response(null, { status: 503 });
    },
    random: () => 0
  });
  const pending = read("http://cms/graphql", {
    ...post,
    signal: caller.signal
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  caller.abort(new Error("caller left"));
  await assert.rejects(pending, { message: "caller left" });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(calls, 1);
});
