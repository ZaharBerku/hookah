import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const { renderSitemapXml } = load(resolve(src, "utils/seo/sitemapXml.ts"));

const BASE = "https://hookahstore.com.ua";
const block = (xml, url) =>
  xml.split("<url>").find((part) => part.includes(`<loc>${url}</loc>`));
const links = (part) =>
  Object.fromEntries(
    [...part.matchAll(/hreflang="([^"]+)" href="([^"]+)"/g)].map(
      ([, hreflang, href]) => [hreflang, href]
    )
  );

test("a page listed in both locales links uk, ru and x-default", () => {
  const xml = renderSitemapXml([
    {
      url: `${BASE}/uk/hookah`,
      lastModified: new Date("2026-12-01T10:00:00Z"),
      changeFrequency: "weekly",
      priority: 0.8
    },
    { url: `${BASE}/ru/hookah`, lastModified: "2026-12-02T10:00:00.000Z" }
  ]);
  assert.match(xml, /xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml"/);
  for (const locale of ["uk", "ru"]) {
    assert.deepEqual(links(block(xml, `${BASE}/${locale}/hookah`)), {
      uk: `${BASE}/uk/hookah`,
      ru: `${BASE}/ru/hookah`,
      "x-default": `${BASE}/uk/hookah`
    });
  }
  const uk = block(xml, `${BASE}/uk/hookah`);
  assert.match(uk, /<lastmod>2026-12-01T10:00:00\.000Z<\/lastmod>/);
  assert.match(uk, /<changefreq>weekly<\/changefreq>/);
  assert.match(uk, /<priority>0\.8<\/priority>/);
});

test("the home pages pair up as well", () => {
  const xml = renderSitemapXml([{ url: `${BASE}/uk` }, { url: `${BASE}/ru` }]);
  assert.equal(links(block(xml, `${BASE}/ru`)).uk, `${BASE}/uk`);
});

test("a page that exists in one locale gets no alternate links", () => {
  const xml = renderSitemapXml([{ url: `${BASE}/ru/blog/only-ru` }]);
  assert.doesNotMatch(xml, /xhtml:link/);
  assert.doesNotMatch(xml, /<lastmod>/);
});

test("alternates given by an entry win and unlisted ones are dropped", () => {
  const xml = renderSitemapXml([
    {
      url: `${BASE}/uk/blog/yak-obraty`,
      alternates: {
        languages: {
          uk: `${BASE}/uk/blog/yak-obraty`,
          ru: `${BASE}/ru/blog/kak-vybrat`,
          "x-default": `${BASE}/uk/blog/yak-obraty`
        }
      }
    },
    { url: `${BASE}/ru/blog/kak-vybrat` },
    {
      url: `${BASE}/uk/blog/solo`,
      alternates: {
        languages: {
          uk: `${BASE}/uk/blog/solo`,
          ru: `${BASE}/ru/blog/missing`,
          "x-default": `${BASE}/uk/blog/solo`
        }
      }
    }
  ]);
  assert.equal(
    links(block(xml, `${BASE}/uk/blog/yak-obraty`)).ru,
    `${BASE}/ru/blog/kak-vybrat`
  );
  assert.equal(links(block(xml, `${BASE}/uk/blog/solo`)).ru, undefined);
});

test("reserved characters in a URL are escaped", () => {
  const xml = renderSitemapXml([{ url: `${BASE}/uk/a?x=1&y=<2>` }]);
  assert.match(
    xml,
    /<loc>https:\/\/hookahstore\.com\.ua\/uk\/a\?x=1&amp;y=&lt;2&gt;<\/loc>/
  );
});

test("a missing or broken date leaves lastmod out instead of failing the sitemap", () => {
  const xml = renderSitemapXml([
    { url: `${BASE}/uk/a`, lastModified: "not a date" },
    { url: `${BASE}/uk/b`, lastModified: null }
  ]);
  assert.doesNotMatch(xml, /<lastmod>/);
  assert.equal(xml.match(/<url>/g).length, 2);
});

test("a date later than the moment of rendering is never emitted as lastmod", () => {
  const now = new Date("2026-12-11T12:00:00.000Z");
  const xml = renderSitemapXml(
    [
      { url: `${BASE}/uk/past`, lastModified: "2026-12-11T11:59:59.000Z" },
      { url: `${BASE}/uk/now`, lastModified: now },
      { url: `${BASE}/uk/future`, lastModified: "2026-12-11T12:00:01.000Z" }
    ],
    now
  );
  assert.match(
    block(xml, `${BASE}/uk/past`),
    /<lastmod>2026-12-11T11:59:59\.000Z<\/lastmod>/
  );
  assert.match(block(xml, `${BASE}/uk/now`), /<lastmod>/);
  assert.doesNotMatch(block(xml, `${BASE}/uk/future`), /<lastmod>/);
});
