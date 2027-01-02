import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { NextRequest } = appRequire("next/server");
const { isRemovedCatalogPath, removedCatalog } = createLoader({})(
  join(src, "lib/removedCatalog.ts")
);

const request = (path, method = "GET") =>
  new NextRequest(new URL(path, "https://hookahstore.com.ua"), { method });

test("removed tobacco brands and their products answer 410", async () => {
  for (const path of [
    "/uk/tobacco/white-smok",
    "/ru/tobacco/420/1-tyutyun-420",
    "/uk/tobacco/Molfar",
    "/uk/tobacco/unity?page=2"
  ]) {
    const response = removedCatalog(request(path));
    assert.equal(response?.status, 410, path);
    assert.equal(response.headers.get("x-robots-tag"), "noindex");
  }
  const body = await removedCatalog(request("/ru/tobacco/flow")).text();
  assert.match(body, /href="\/ru\/tobacco"/);
  assert.equal(
    await removedCatalog(request("/uk/tobacco/yummy", "HEAD")).text(),
    ""
  );
});

test("kept brands and same slugs in other categories pass through", () => {
  for (const path of [
    "/uk/tobacco",
    "/uk/tobacco/swipe",
    "/uk/tobacco/swipe/1-swipe",
    "/uk/coal/kokosove/unity",
    "/en/tobacco/flow",
    "/uk/hookah/flow"
  ]) {
    assert.equal(
      isRemovedCatalogPath(new URL(path, "https://x.ua").pathname),
      false,
      path
    );
    assert.equal(removedCatalog(request(path)), undefined, path);
  }
});

test("removed tobacco pages take priority over pagination and product lookups", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ path: null })
  );
  const middleware = createLoader({})(join(src, "middleware.ts")).default;
  for (const locale of ["uk", "ru"]) {
    for (const method of ["GET", "HEAD"]) {
      for (const path of [
        "flow?page=10000",
        "molfar/621-kalyan-karma-3-0-clear-walnut"
      ]) {
        const response = await middleware(
          request(`/${locale}/tobacco/${path}`, method)
        );
        assert.equal(response.status, 410);
        assert.equal(response.headers.get("location"), null);
      }
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});
