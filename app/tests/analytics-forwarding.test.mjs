import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import { test } from "node:test";

import nextConfig from "../next.config.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig } =
  appRequire("next/experimental/testing/server");
const { NextRequest } = appRequire("next/server");
const { default: middleware, config } = createLoader({})(
  join(src, "middleware.ts")
);

const store = "https://store.example";
const marker = "only-local";
const delivery = {
  accept: "*/*",
  "accept-encoding": "gzip, br",
  "accept-language": "uk",
  "cache-control": "no-cache",
  connection: "keep-alive",
  "content-encoding": "gzip",
  "content-length": "9",
  "content-type": "text/plain",
  host: "store.example",
  "if-none-match": '"etag"',
  origin: store,
  range: "bytes=0-1",
  "sec-ch-ua-mobile": "?0",
  "sec-fetch-site": "same-origin",
  "user-agent": "Browser",
  "x-forwarded-for": "192.0.2.7",
  "x-forwarded-proto": "https",
  "x-real-ip": "192.0.2.7"
};
const secrets = {
  authorization: `Bearer ${marker}`,
  cookie: `__Host-customer=${marker}`,
  "next-url": `/uk/account/${marker}`,
  "proxy-authorization": marker,
  referer: `${store}/uk/orders/${marker}?key=${marker}`,
  "x-customer-action": marker,
  "x-unexpected": marker,
  "x-vercel-oidc-token": marker
};
const requests = [
  ["GET", "/ingest/static/recorder.js?v=1"],
  ["GET", "/ingest/array/key/config.js"],
  ["POST", "/ingest/i/v0/e/?compression=gzip-js"],
  ["POST", "/ingest/flags?v=2"],
  ["POST", "/INGEST/s?ver=1"]
];

const forwarded = ({ headers }) =>
  Object.fromEntries(
    (headers.get("x-middleware-override-headers") ?? "")
      .split(",")
      .map((name) => [name, headers.get("x-middleware-request-" + name)])
  );

test("requests to the analytics rewrites leave with their delivery headers and without anything private", async (t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("no lookups"));
  for (const [method, path] of requests) {
    const url = store + path;
    assert.ok(unstable_doesMiddlewareMatch({ config, nextConfig, url }), path);
    const request = new NextRequest(url, {
      method,
      headers: { ...delivery, ...secrets },
      ...(method === "POST" && { body: "synthetic" })
    });
    const response = await middleware(request);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-middleware-next"), "1");
    for (const name of ["location", "set-cookie", "x-middleware-rewrite"])
      assert.equal(response.headers.has(name), false, name);
    assert.deepEqual(forwarded(response), delivery);
    assert.ok(!JSON.stringify([...response.headers]).includes(marker));
    assert.equal(request.bodyUsed, false);
  }
});

test("an encoded or broken analytics path is not sent to the locale handling", async () => {
  const next = async (path) => {
    const url = store + path;
    const response = await middleware(
      new NextRequest(url, { headers: secrets })
    );
    return [
      response.headers.get("x-middleware-next"),
      JSON.stringify([...response.headers]).includes(marker)
    ];
  };
  assert.deepEqual(await next("/%69ngest/static/recorder.js"), ["1", false]);
  assert.deepEqual(await next("/ingest/%zz"), ["1", false]);
});

test("the analytics rewrites keep their hosts, paths and queries", async () => {
  for (const [path, destination] of [
    [
      "/ingest/static/recorder.js?v=1",
      "https://eu-assets.i.posthog.com/static/recorder.js?v=1"
    ],
    [
      "/ingest/i/v0/e?compression=gzip-js",
      "https://eu.i.posthog.com/i/v0/e?compression=gzip-js"
    ]
  ]) {
    const response = await unstable_getResponseFromNextConfig({
      url: store + path,
      nextConfig
    });
    assert.equal(response.headers.get("x-middleware-rewrite"), destination);
  }
});

test("every rewrite to another host is covered by the middleware", async () => {
  const external = (await nextConfig.rewrites()).filter(({ destination }) =>
    /^https?:/.test(destination)
  );
  assert.ok(external.length);
  for (const { source } of external) {
    const url = store + source.replace("/:path*", "/one/two");
    assert.ok(unstable_doesMiddlewareMatch({ config, nextConfig, url }), url);
    const response = await middleware(
      new NextRequest(url, { headers: secrets })
    );
    assert.ok(!JSON.stringify([...response.headers]).includes(marker), url);
  }
  for (const path of ["/ingested/one", "/api/account/profile", "/sitemap.xml"])
    assert.equal(
      unstable_doesMiddlewareMatch({ config, nextConfig, url: store + path }),
      false,
      path
    );
});
