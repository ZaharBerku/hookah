import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

import { legacyRedirects } from "../redirects.mjs";

const require = createRequire(import.meta.url);
const {
  getPathMatch
} = require("next/dist/shared/lib/router/utils/path-match");
const {
  matchHas,
  prepareDestination
} = require("next/dist/shared/lib/router/utils/prepare-destination");

const resolveRedirect = (url, cookies = {}, headers = {}) => {
  const { pathname, searchParams } = new URL(url, "https://example.test");
  const query = Object.fromEntries(searchParams);
  for (const route of legacyRedirects) {
    const params = getPathMatch(route.source, { removeUnnamedParams: true })(
      pathname
    );
    if (!params) continue;
    const hasParams = matchHas(
      { headers, cookies },
      query,
      route.has,
      route.missing
    );
    if (!hasParams) continue;
    const { parsedDestination } = prepareDestination({
      appendParamsToQuery: false,
      destination: route.destination,
      params: { ...params, ...hasParams },
      query
    });
    const search = new URLSearchParams(parsedDestination.query).toString();
    return {
      location: `${parsedDestination.pathname}${search ? `?${search}` : ""}`,
      permanent: route.permanent
    };
  }
  return null;
};

test("locale-less section paths redirect permanently to the uk locale", () => {
  for (const [from, to] of [
    ["/tobacco/absolem", "/uk/tobacco/absolem"],
    ["/accessory/shhipczi/gramm", "/uk/accessory/shhipczi/gramm"],
    [
      "/accessory/kalaudi/kaloud/313-regulyator-zharu-kalaud-lotus-sriblyastij",
      "/uk/accessory/kalaudi/kaloud/313-regulyator-zharu-kalaud-lotus-sriblyastij"
    ],
    ["/coal/gorihove", "/uk/coal/gorihove"],
    ["/bong/bonhy", "/uk/bong/bonhy"],
    ["/pod/pod-systemy", "/uk/pod/pod-systemy"],
    ["/hookah", "/uk/hookah"],
    ["/top-products", "/uk/top-products"],
    ["/blog", "/uk/blog"],
    ["/blog/vybir-vuhillya", "/uk/blog/vybir-vuhillya"],
    ["/tobacco?utm_source=x", "/uk/tobacco?utm_source=x"]
  ]) {
    assert.deepEqual(resolveRedirect(from), { location: to, permanent: true });
  }
});

test("the old cola segment becomes coal and keeps the locale", () => {
  assert.deepEqual(resolveRedirect("/uk/cola/kokosove"), {
    location: "/uk/coal/kokosove",
    permanent: true
  });
  assert.deepEqual(resolveRedirect("/ru/cola/kokosove/ignis"), {
    location: "/ru/coal/kokosove/ignis",
    permanent: true
  });
  assert.deepEqual(resolveRedirect("/cola/kokosove"), {
    location: "/uk/coal/kokosove",
    permanent: true
  });
});

test("old site pages point at their nearest current page", () => {
  assert.equal(resolveRedirect("/hook2").location, "/uk/hookah");
  assert.equal(resolveRedirect("/home-v4").location, "/uk");
});

test("the retired Yahya hose spring points at the same Hornet spring", () => {
  const hornet =
    "accessory/inshi-aksesuary-dlia-kalianu/hornet/957-pruzhina-dlya-shlanga-kalyanu-hornet-black";
  for (const locale of ["uk", "ru"]) {
    for (const product of [
      "1013-pruzhina-dlya-shlanga-kalyanu-yahya-chorna",
      "1013"
    ]) {
      assert.deepEqual(
        resolveRedirect(
          `/${locale}/accessory/inshi-aksesuary-dlia-kalianu/yahya/${product}`
        ),
        { location: `/${locale}/${hornet}`, permanent: true }
      );
    }
  }
  assert.equal(
    resolveRedirect(
      "/uk/accessory/inshi-aksesuary-dlia-kalianu/hornet/10130-other-product"
    ),
    null
  );
});

test("the root redirects permanently unless the visitor chose Russian", () => {
  assert.deepEqual(resolveRedirect("/"), { location: "/uk", permanent: true });
  assert.deepEqual(resolveRedirect("/", { NEXT_LOCALE: "uk" }), {
    location: "/uk",
    permanent: true
  });
  assert.equal(resolveRedirect("/", { NEXT_LOCALE: "ru" }), null);
});

test("the root leaves Russian-speaking browsers to locale detection", () => {
  for (const language of ["ru", "ru-RU,ru;q=0.9", "en-US,en;q=0.9,ru;q=0.8"]) {
    assert.equal(
      resolveRedirect("/", {}, { "accept-language": language }),
      null,
      language
    );
  }
  for (const language of ["uk-UA,uk;q=0.9", "en-US,en;q=0.9", "uk,en;q=0.8"]) {
    assert.deepEqual(
      resolveRedirect("/", {}, { "accept-language": language }),
      { location: "/uk", permanent: true },
      language
    );
  }
});

test("localized and unknown paths are left to the app", () => {
  for (const path of [
    "/uk",
    "/ru/hookah",
    "/uk/tobacco/absolem",
    "/sitemap.xml",
    "/robots.txt",
    "/api/graphql",
    "/hookahs",
    "/coalition"
  ]) {
    assert.equal(resolveRedirect(path), null, path);
  }
});
