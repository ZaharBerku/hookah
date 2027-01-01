import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { freshBuildDir } from "./support/build.mjs";

const MARKERS = {
  swiper: "swiper-wrapper",
  photoswipe: "pswp__",
  markdown: "atxHeading",
  zod: "ZodError",
  "rc-slider": "rc-slider"
};
const gamePage = "/[locale]/game/assembly/page";
const ROUTES = {
  [gamePage]: {
    without: ["swiper", "photoswipe", "markdown", "zod", "rc-slider"]
  },
  "/[locale]/hookah/page": { without: [] },
  "/[locale]/hookah/[brand]/[hookahId]/page": { without: [] },
  "/[locale]/cart/page": { without: [] },
  "/[locale]/page": {
    without: ["swiper", "photoswipe", "markdown", "zod", "rc-slider"]
  },
  "/[locale]/tobacco/[brand]/page": {
    without: ["swiper", "photoswipe", "markdown", "zod"],
    with: ["rc-slider"]
  },
  "/[locale]/tobacco/[brand]/[tobaccoId]/page": {
    without: ["swiper", "photoswipe", "markdown", "zod", "rc-slider"]
  },
  ...Object.fromEntries(
    [
      "/[locale]/bong/page",
      "/[locale]/bong/[type]/page",
      "/[locale]/bong/[type]/sklyani/page",
      "/[locale]/bong/[type]/[brand]/page",
      "/[locale]/pod/page",
      "/[locale]/pod/[type]/page",
      "/[locale]/pod/[type]/[brand]/page",
      "/[locale]/pod/pod-systemy/do-500-hrn/page"
    ].map((route) => [
      route,
      {
        without: ["swiper", "photoswipe", "markdown", "zod"],
        with: ["rc-slider"]
      }
    ])
  ),
  ...Object.fromEntries(
    [
      "/[locale]/accessory/[type]/[brand]/[accessoryId]/page",
      "/[locale]/bong/[type]/[brand]/[bongId]/page",
      "/[locale]/pod/[type]/[brand]/[podId]/page"
    ].map((route) => [
      route,
      { without: ["swiper", "photoswipe", "markdown", "zod", "rc-slider"] }
    ])
  ),
  "/[locale]/cart/checkout/page": {
    without: ["swiper", "photoswipe", "markdown"],
    with: ["zod"]
  }
};

// Next 16 lists other routes' client modules in a page's manifest too, so only the modules whose
// entry chunk is the page or a layout or boundary above it count.
const ownEntry = (route) => {
  const routeDir = route.slice(0, -"/page".length);
  return (chunk) => {
    const match = /^static\/chunks\/app(\/.*)?\/([^/]+)-[0-9a-f]+\.js$/.exec(
      chunk
    );
    if (!match) return false;
    const [, dir = "", name] = match;
    return name === "page"
      ? dir === routeDir
      : dir === routeDir || routeDir.startsWith(`${dir}/`);
  };
};

const clientChunks = (buildDir, route) => {
  const file = join(
    buildDir,
    `server/app${route}_client-reference-manifest.js`
  );
  assert.ok(existsSync(file), `${route} is in the build`);
  const scope = {};
  runInNewContext(readFileSync(file, "utf8"), scope);
  const { clientModules } = scope.__RSC_MANIFEST[route];
  const own = ownEntry(route);
  const files = new Set();
  for (const { chunks } of Object.values(clientModules)) {
    const js = chunks
      .filter((chunk) => chunk.endsWith(".js"))
      .map(decodeURIComponent);
    const entries = js.filter((chunk) =>
      chunk.startsWith("static/chunks/app/")
    );
    if (entries.length && !entries.some(own)) continue;
    for (const chunk of js) files.add(chunk);
  }
  return files;
};

test("each route loads only the heavy libraries it renders", (t) => {
  const buildDir = freshBuildDir(t);
  if (!buildDir) return;
  for (const [route, expected] of Object.entries(ROUTES)) {
    const files = clientChunks(buildDir, route);
    const code = [...files]
      .filter((file) => file.endsWith(".js"))
      .map((file) => readFileSync(join(buildDir, file), "utf8"))
      .join("\n");
    for (const marker of [
      "hookah-store:assembly:record:v1",
      "/games/assembly/pieces.svg"
    ]) {
      assert.equal(
        code.includes(marker),
        route === gamePage,
        route + " game asset " + marker
      );
    }
    for (const library of expected.without) {
      assert.equal(
        code.includes(MARKERS[library]),
        false,
        `${route} must not load ${library}`
      );
    }
    for (const library of expected.with ?? []) {
      assert.equal(
        code.includes(MARKERS[library]),
        true,
        `${route} is expected to load ${library}`
      );
    }
  }
});
