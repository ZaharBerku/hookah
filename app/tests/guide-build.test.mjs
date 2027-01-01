import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";

import { freshBuildDir } from "./support/build.mjs";
import { guideLocales } from "./support/guide-texts.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const { GUIDE_IDS } = load(resolve(src, "guides/ids.ts"));
const { guideContent } = load(resolve(src, "guides/content.ts"));

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

test("guide content stays out of the client chunks", (t) => {
  const buildDir = freshBuildDir(t);
  if (!buildDir) return;
  // A runtime reads --guide-top by name, so the sheet is known by its declaration.
  const markers = ["article-title", "[data-guide", "--guide-top:"];
  for (const id of GUIDE_IDS) {
    const { css } = guideContent(id, "uk");
    if (css.includes(`@keyframes guide-${id}-`)) markers.push(`guide-${id}-`);
    for (const locale of guideLocales)
      markers.push(guideContent(id, locale).faq[0].question);
  }
  const chunks = walk(join(buildDir, "static")).filter((file) =>
    /\.(js|css)$/.test(file)
  );
  assert.ok(chunks.length > 10);
  for (const file of chunks) {
    const code = readFileSync(file, "utf8");
    for (const marker of markers) {
      assert.ok(
        !code.includes(marker),
        `${marker} in ${relative(buildDir, file)}`
      );
    }
  }
});

test("a rendered guide page has the one global sheet and its own scoped one", (t) => {
  const buildDir = freshBuildDir(t);
  if (!buildDir) return;
  // A page rendered on demand is kept under server/route-cache, a prerendered one under server/app.
  const pages = walk(join(buildDir, "server"))
    .filter((file) => file.endsWith(".html"))
    .map((file) => ({
      page: relative(buildDir, file),
      html: readFileSync(file, "utf8")
    }))
    .filter(({ html }) => /<div data-guide="[a-z]+"/.test(html));
  if (pages.length === 0) {
    t.skip("the build has rendered no guide page yet");
    return;
  }
  for (const { page, html } of pages) {
    const head = html.slice(0, html.indexOf("</head>"));
    assert.equal(head.match(/<style id="global-css">/g)?.length, 1, page);
    assert.equal(html.match(/id="global-css"/g)?.length, 1, page);
    assert.doesNotMatch(html, /<link[^>]+rel="stylesheet"/, page);
    const [, id] = html.match(/<div data-guide="([a-z]+)"/);
    const article = html.slice(
      html.indexOf("<article data-blog-article"),
      html.indexOf("</article>")
    );
    assert.equal(article.match(/<style>/g)?.length, 1, page);
    assert.match(article, new RegExp(`<style>\\[data-guide\\]\\{`), page);
    assert.ok(article.includes(`[data-guide=${id}]`), page);
    assert.equal(article.match(/<div data-guide="/g)?.length, 1, page);
    assert.equal(article.match(/<h1[ >]/g)?.length, 1, page);
    assert.match(
      article,
      /<div data-guide="[a-z]+"><script>document\.currentScript\.parentElement\.classList\.add\("enhanced"\)<\/script><svg/,
      page
    );
    assert.equal(article.match(/<script/g)?.length, 1, page);
  }
});
