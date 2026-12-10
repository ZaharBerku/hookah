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

test("removed tobacco brand pages redirect to the category", () => {
  for (const [path, target] of [
    ["/uk/tobacco/white-smok", "/uk/tobacco"],
    ["/uk/tobacco/Molfar", "/uk/tobacco"],
    ["/ru/tobacco/indigo/", "/ru/tobacco"],
    ["/uk/tobacco/unity?page=2", "/uk/tobacco"]
  ]) {
    const response = removedCatalog(request(path));
    assert.equal(response?.status, 301, path);
    assert.equal(
      response.headers.get("location"),
      `https://hookahstore.com.ua${target}`
    );
  }
});

test("products of removed tobacco brands answer 410", async () => {
  for (const path of [
    "/ru/tobacco/420/1-tyutyun-420",
    "/uk/tobacco/flow/2-flow-mango/"
  ]) {
    const response = removedCatalog(request(path));
    assert.equal(response?.status, 410, path);
    assert.equal(response.headers.get("x-robots-tag"), "noindex");
  }
  const product = "/ru/tobacco/flow/2-flow-mango";
  assert.match(
    await removedCatalog(request(product)).text(),
    /href="\/ru\/tobacco"/
  );
  assert.equal(await removedCatalog(request(product, "HEAD")).text(), "");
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
