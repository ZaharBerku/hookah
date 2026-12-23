import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { legacyRedirects } from "../redirects.mjs";
import { adviseFacts } from "./support/advisories.mjs";
import { isLiveRoute } from "./support/live-routes.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { getPathMatch } = appRequire(
  "next/dist/shared/lib/router/utils/path-match"
);
const { pathToRegexp } = appRequire("next/dist/compiled/path-to-regexp");

const uk = JSON.parse(
  readFileSync(new URL("../messages/uk.json", import.meta.url), "utf8")
);
const BASE = "https://seo.example";

const withBaseUrl = (t, value) => {
  const saved = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = value;
  t.after(() => {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = saved;
  });
};

const loadRoute = () => createLoader({})(join(src, "app/llms.txt/route.ts"));

test("llms.txt is a static plain-text route built on the configured base URL", async (t) => {
  withBaseUrl(t, `${BASE}/`);
  const route = loadRoute();
  assert.equal(route.dynamic, "force-static");
  const response = route.GET();
  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get("content-type"),
    "text/plain; charset=utf-8"
  );
  const text = await response.text();
  assert.ok(text.includes(`${BASE}/uk/returns`));
  assert.doesNotMatch(text, /seo\.example\/\//);
});

test("llms.txt follows the llmstxt.org layout with live Ukrainian links", (t) => {
  withBaseUrl(t, BASE);
  const { llmsText } = createLoader({})(join(src, "utils/seo/llmsText.ts"));
  const text = llmsText();
  const lines = text.split("\n");
  assert.equal(lines[0], "# Hookah Store");
  assert.equal(lines.filter((line) => /^# /.test(line)).length, 1);
  assert.match(lines[2], /^> \S/);
  assert.deepEqual(
    lines.filter((line) => line.startsWith("## ")),
    ["## Каталог", "## Покупцям", "## Optional"]
  );
  const firstSection = lines.findIndex((line) => line.startsWith("## "));
  for (const line of lines.slice(firstSection))
    assert.ok(
      line === "" || line.startsWith("## ") || /^- \[[^\]]+\]\(/.test(line),
      `not a link list item: ${line}`
    );

  const links = [...text.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map(
    ([, , href]) => href
  );
  const local = links
    .filter((href) => href.startsWith(`${BASE}/uk/`))
    .map((href) => href.slice(BASE.length));
  for (const path of [
    "/uk/hookah",
    "/uk/coal",
    "/uk/accessory",
    "/uk/tobacco",
    "/uk/delivery-payment",
    "/uk/returns",
    "/uk/contacts",
    "/uk/about",
    "/uk/blog"
  ])
    assert.ok(local.includes(path), path);
  for (const path of local) assert.ok(isLiveRoute(uk, path), path);
  assert.equal(new Set(links).size, links.length);
  for (const href of links)
    assert.match(href, /^https:\/\//, `${href} is not absolute`);
  assert.ok(links.includes(`${BASE}/sitemap.xml`));
});

test("llms.txt states the store facts before the link sections without an address", () => {
  const { llmsText } = createLoader({})(join(src, "utils/seo/llmsText.ts"));
  const full = llmsText(BASE);
  const text = full.slice(0, full.indexOf("\n## "));
  for (const fact of [
    "лише онлайн",
    "фізичної адреси магазину немає",
    "Новою поштою",
    "1–2 днів",
    "1–3 дні",
    "накладений платіж",
    "передплата на рахунок",
    "14 днів",
    "персональні мундштуки",
    "не пізніше ніж через 30 днів",
    "+38 (063) 616-5809",
    "hookahstore.com.ua@gmail.com",
    "з понеділка по п'ятницю",
    "https://www.instagram.com/hookahstore.ua/"
  ])
    assert.ok(text.includes(fact), fact);
  assert.doesNotMatch(text, /igsh|вул\.|вулиця/i);
  adviseFacts("uk llms.txt", text, [/самовив/gi]);
});

test("/llms.txt bypasses the locale middleware and legacy redirects and is crawlable", () => {
  const { config } = createLoader({
    "next-intl/middleware": { __esModule: true, default: () => () => null },
    "@/utils/navigation": {}
  })(join(src, "middleware.ts"));
  assert.equal(
    config.matcher.some((pattern) => pathToRegexp(pattern).test("/llms.txt")),
    false
  );
  for (const { source } of legacyRedirects)
    assert.equal(getPathMatch(source)("/llms.txt"), false, source);

  const { default: robots } = createLoader({})(join(src, "app/robots.ts"));
  const blocks = (pattern) =>
    new RegExp(
      `^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}`
    ).test("/llms.txt");
  for (const rule of [robots().rules].flat()) {
    assert.equal(rule.userAgent, "*");
    for (const pattern of [rule.disallow ?? []].flat())
      assert.equal(blocks(pattern), false, pattern);
  }
});
