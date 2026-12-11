import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { freshBuildDir } from "./support/build.mjs";

const MARKERS = {
  swiper: "swiper-wrapper",
  photoswipe: "pswp__",
  markdown: "atxHeading",
  zod: "ZodError",
  "rc-slider": "rc-slider"
};
const LAYOUTS = ["/layout", "/[locale]/layout"];
const ROUTES = {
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

test("each route loads only the heavy libraries it renders", (t) => {
  const buildDir = freshBuildDir(t);
  if (!buildDir) return;
  const { pages } = JSON.parse(
    readFileSync(join(buildDir, "app-build-manifest.json"), "utf8")
  );
  for (const [route, expected] of Object.entries(ROUTES)) {
    const files = new Set(
      [...LAYOUTS, route].flatMap((entry) => pages[entry] ?? [])
    );
    assert.ok(pages[route], `${route} is in the build`);
    const code = [...files]
      .filter((file) => file.endsWith(".js"))
      .map((file) => readFileSync(join(buildDir, file), "utf8"))
      .join("\n");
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
