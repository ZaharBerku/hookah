import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { NextRequest } = appRequire("next/server");

const { articlePathApiUrl, articleRedirectPath, parseArticleUrl } =
  createLoader({})(join(src, "utils/seo/articleRoute.ts"));

test("only article URLs of a known locale with a valid slug are parsed", () => {
  assert.deepEqual(parseArticleUrl("/ru/blog/vybir-vuhillya"), {
    locale: "ru",
    slug: "vybir-vuhillya"
  });
  assert.deepEqual(parseArticleUrl("/uk/blog/a1"), {
    locale: "uk",
    slug: "a1"
  });
  for (const pathname of [
    "/",
    "/uk",
    "/uk/blog",
    "/uk/blog/",
    "/en/blog/vybir-vuhillya",
    "/uk/news/vybir-vuhillya",
    "/uk/blog/Vybir",
    "/uk/blog/vybir--vuhillya",
    "/uk/blog/vybir%20vuhillya",
    "/uk/blog/vybir-vuhillya/extra",
    `/uk/blog/${"a".repeat(201)}`
  ]) {
    assert.equal(parseArticleUrl(pathname), undefined, pathname);
  }
  assert.equal(
    articlePathApiUrl("ru", "vybir-vuhillya"),
    "/api/article-path/ru/vybir-vuhillya"
  );
});

test("a redirect goes only to the same locale's blog or one of its articles", () => {
  const requested = { locale: "ru", slug: "vybir-vuhillya" };
  assert.equal(
    articleRedirectPath(requested, "/ru/blog/vybor-uglya"),
    "/ru/blog/vybor-uglya"
  );
  assert.equal(
    articleRedirectPath(requested, "/ru/blog", "?utm_source=x"),
    "/ru/blog?utm_source=x"
  );
  for (const target of [
    null,
    undefined,
    ["ru", "blog"],
    "/ru/blog/vybir-vuhillya",
    "/uk/blog/vybor-uglya",
    "/ru/blog/",
    "/ru/blog/Upper",
    "/ru/blog/a/b",
    "/ru/tobacco",
    "ru/blog",
    "//evil.example/ru/blog",
    "https://evil.example/ru/blog",
    "/ru/blog/..",
    "/ru/blog/a\\b",
    `/ru/blog/${"a".repeat(201)}`
  ]) {
    assert.equal(
      articleRedirectPath(requested, target),
      undefined,
      JSON.stringify(target)
    );
  }
});

test("the article path endpoint answers JSON for known locales only", async () => {
  const asked = [];
  const handler = createLoader({
    "@/lib/articles": {
      findArticleRedirect: async (locale, slug) => {
        asked.push([locale, slug]);
        return slug === "vybir-vuhillya" ? "/ru/blog/vybor-uglya" : null;
      }
    }
  })(join(src, "app/api/article-path/[locale]/[slug]/route.ts"));
  assert.equal(handler.dynamic, "force-dynamic");
  const call = (locale, slug) =>
    handler.GET(new Request("https://x.example"), { params: { locale, slug } });

  let response = await call("ru", "vybir-vuhillya");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { path: "/ru/blog/vybor-uglya" });
  response = await call("uk", "unknown");
  assert.deepEqual(await response.json(), { path: null });
  response = await call("en", "vybir-vuhillya");
  assert.equal(response.status, 404);
  for (const slug of ["Bad-Slug", "a".repeat(201)]) {
    response = await call("uk", slug);
    assert.equal(response.status, 404);
  }
  response = await call("uk", "a".repeat(200));
  assert.equal(response.status, 200);
  assert.deepEqual(asked, [
    ["ru", "vybir-vuhillya"],
    ["uk", "unknown"],
    ["uk", "a".repeat(200)]
  ]);
});

const setUpMiddleware = (t, answer) => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return answer(String(url));
  };
  console.error = () => {};
  t.after(() => {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  });
  const { articleRedirect } = createLoader({})(
    join(src, "lib/articleRedirect.ts")
  );
  const request = (path, init) =>
    articleRedirect(new NextRequest(`https://store.example${path}`, init));
  return { calls, request };
};

test("a slug from the other locale is redirected temporarily for document requests", async (t) => {
  const { calls, request } = setUpMiddleware(t, (url) =>
    Response.json({
      path: url.endsWith("/only-uk") ? "/ru/blog" : "/ru/blog/vybor-uglya"
    })
  );
  for (const [path, init, location] of [
    ["/ru/blog/vybir-vuhillya", undefined, "/ru/blog/vybor-uglya"],
    [
      "/ru/blog/vybir-vuhillya?utm_source=x",
      { headers: { "sec-fetch-dest": "document" } },
      "/ru/blog/vybor-uglya?utm_source=x"
    ],
    ["/ru/blog/only-uk", { method: "HEAD" }, "/ru/blog"]
  ]) {
    const response = await request(path, init);
    assert.equal(response.status, 307, path);
    assert.equal(
      response.headers.get("location"),
      `https://store.example${location}`,
      path
    );
  }
  assert.equal(
    calls[0].url,
    "https://store.example/api/article-path/ru/vybir-vuhillya"
  );
  for (const { init } of calls) {
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test("existing and unknown articles and other URLs pass through to the page", async (t) => {
  const { calls, request } = setUpMiddleware(t, () =>
    Response.json({ path: null })
  );
  assert.equal(await request("/uk/blog/vybir-vuhillya"), undefined);
  assert.equal(calls.length, 1);
  for (const path of [
    "/uk",
    "/uk/blog",
    "/uk/blog/Not-A-Slug",
    "/uk/blog/a/b"
  ]) {
    assert.equal(await request(path), undefined, path);
  }
  assert.equal(
    await request("/ru/blog/vybir-vuhillya", { method: "POST" }),
    undefined
  );
  for (const headers of [
    { "sec-fetch-dest": "empty", RSC: "1" },
    { "sec-fetch-dest": "empty", "next-router-prefetch": "1" }
  ]) {
    assert.equal(
      await request("/ru/blog/vybir-vuhillya", { headers }),
      undefined
    );
  }
  assert.equal(calls.length, 1);
});

test("a failed or malformed article lookup lets the request through", async (t) => {
  for (const answer of [
    () => {
      throw new TypeError("fetch failed");
    },
    () => new Response("down", { status: 500 }),
    () =>
      new Response(null, {
        status: 307,
        headers: { location: "https://evil.example/ru/blog" }
      }),
    () => new Response("not json", { status: 200 }),
    () => Response.json(null),
    () => Response.json({ path: "https://evil.example/ru/blog" }),
    () => Response.json({ path: "//evil.example/ru/blog" }),
    () => Response.json({ path: "/uk/blog/vybir-vuhillya" }),
    () => Response.json({ path: ["ru", "blog"] })
  ]) {
    const { request } = setUpMiddleware(t, answer);
    assert.equal(
      await request("/ru/blog/vybir-vuhillya"),
      undefined,
      String(answer)
    );
  }
});

const localeResponse = new Response("locale response");
const loadMiddleware = () =>
  createLoader({
    "next-intl/middleware": {
      __esModule: true,
      default: () => () => localeResponse
    },
    "@/utils/navigation": {}
  })(join(src, "middleware.ts"));

test("the middleware runs for article URLs but never for the article lookup endpoint", () => {
  const { pathToRegexp } = appRequire("next/dist/compiled/path-to-regexp");
  const { config } = loadMiddleware();
  const matches = (path) =>
    config.matcher.some((pattern) => pathToRegexp(pattern).test(path));
  assert.ok(matches("/ru/blog/vybir-vuhillya"));
  for (const path of [
    "/api/article-path/ru/vybir-vuhillya",
    "/api/article-path"
  ]) {
    assert.equal(matches(path), false, path);
  }
});

test("the middleware redirects article URLs before the locale handling", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) =>
    Response.json({
      path: String(url).endsWith("/vybir-vuhillya")
        ? "/ru/blog/vybor-uglya"
        : null
    });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const middleware = loadMiddleware().default;
  const moved = await middleware(
    new NextRequest("https://store.example/ru/blog/vybir-vuhillya")
  );
  assert.equal(moved.status, 307);
  assert.equal(
    moved.headers.get("location"),
    "https://store.example/ru/blog/vybor-uglya"
  );
  assert.equal(
    await middleware(
      new NextRequest("https://store.example/ru/blog/vybor-uglya")
    ),
    localeResponse
  );
});
