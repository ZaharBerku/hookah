import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { legacyRedirects } from "../redirects.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { isNotFound } from "./support/next-store.mjs";

const React = appRequire("react");
const { createTranslator } = appRequire("next-intl");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { getPathMatch } = appRequire(
  "next/dist/shared/lib/router/utils/path-match"
);

const locales = ["uk", "ru"];
const pages = {
  "delivery-payment": "Delivery",
  returns: "Returns",
  contacts: "Contacts",
  about: "About"
};
const messages = Object.fromEntries(
  locales.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(
        new URL(`../messages/${locale}.json`, import.meta.url),
        "utf8"
      )
    )
  ])
);
const base = (
  process.env.NEXT_PUBLIC_BASE_URL || "https://hookahstore.com.ua"
).replace(/\/+$/, "");

for (const locale of locales) {
  test(`${locale}: every info page has distinct metadata and footer links`, () => {
    const titles = new Set();
    const descriptions = new Set();
    const footer = messages[locale].Nav.footerInfo;
    assert.ok(footer.title);
    assert.deepEqual(
      footer.links.map(({ link }) => link),
      Object.keys(pages).map((path) => `/${path}`)
    );
    assert.ok(footer.links.every(({ name }) => name));
    for (const namespace of Object.values(pages)) {
      const page = messages[locale].Pages[namespace];
      assert.ok(page.title && page.metaTitle && page.metaDescription);
      assert.ok(page.sections.length > 0);
      for (const section of page.sections) {
        assert.ok(section.title);
        assert.ok(section.paragraphs?.length || section.items?.length);
      }
      titles.add(page.metaTitle);
      descriptions.add(page.metaDescription);
    }
    assert.equal(titles.size, 4);
    assert.equal(descriptions.size, 4);
  });

  test(`${locale}: info pages render localized headings and matching breadcrumbs and canonical URLs`, async () => {
    const localesSet = [];
    const load = createLoader({
      "next-intl/server": {
        getTranslations: async ({ locale, namespace }) =>
          createTranslator({
            locale,
            messages: messages[locale],
            namespace,
            onError: (error) => {
              throw error;
            }
          }),
        unstable_setRequestLocale: (locale) => localesSet.push(locale)
      },
      "@/componets/atoms/Icon": { Icon: () => null },
      "@/utils/navigation": { locales }
    });

    for (const [path, namespace] of Object.entries(pages)) {
      const page = load(resolve(src, `app/[locale]/${path}/page.tsx`));
      const args = { params: { locale } };
      assert.equal(page.dynamic, "force-static");
      assert.equal(page.revalidate, false);
      assert.deepEqual(page.generateStaticParams(), []);

      const copy = messages[locale].Pages[namespace];
      const canonical = `${base}/${locale}/${path}`;
      const metadata = await page.generateMetadata(args);
      assert.equal(metadata.title, copy.metaTitle);
      assert.equal(metadata.description, copy.metaDescription);
      assert.deepEqual(metadata.alternates, {
        canonical,
        languages: {
          uk: `${base}/uk/${path}`,
          ru: `${base}/ru/${path}`,
          "x-default": `${base}/uk/${path}`
        }
      });
      assert.equal(metadata.openGraph.url, canonical);
      assert.deepEqual(
        metadata.openGraph.images.map(({ url }) => url.split("/").at(-1)),
        ["og-image.png"]
      );

      const element = await page.default(args);
      const html = renderToStaticMarkup(await element.type(element.props));
      assert.equal((html.match(/<h1\b/g) || []).length, 1);
      const markupText = (text) =>
        renderToStaticMarkup(React.createElement(React.Fragment, null, text));
      assert.ok(html.includes(markupText(copy.title)));
      for (const { title } of copy.sections)
        assert.ok(html.includes(markupText(title)), title);
      assert.equal((html.match(/<h2\b/g) || []).length, copy.sections.length);
      const home = `/${locale}`;
      assert.ok(html.includes(`href="${home}"`));
      assert.match(html, /aria-current="page"/);

      const [structured] = [
        ...html.matchAll(
          /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g
        )
      ].map((match) => JSON.parse(match[1]));
      assert.equal(structured["@type"], "BreadcrumbList");
      assert.deepEqual(structured.itemListElement, [
        {
          "@type": "ListItem",
          position: 1,
          name: messages[locale].Breadcrumb.home,
          item: `${base}${home}`
        },
        { "@type": "ListItem", position: 2, name: copy.title, item: canonical }
      ]);
      assert.equal(localesSet.at(-1), locale);
      const internalLinks = copy.sections
        .flatMap(({ paragraphs = [], items = [] }) => [...paragraphs, ...items])
        .flatMap((text) => [...text.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)]);
      assert.ok(internalLinks.length > 0, path);
      for (const [, text, href] of internalLinks) {
        assert.ok(
          html.includes(
            `<a class="text-primary-text underline" href="${href}">${markupText(text)}</a>`
          ),
          `${path}: ${href}`
        );
      }
      assert.doesNotMatch(html, /\]\(/);
      if (path === "contacts") {
        assert.match(html, /href="tel:\+380636165809"/);
        assert.ok(
          html.includes(
            '<a href="mailto:hookahstore.com.ua@gmail.com" class="text-primary-text underline">hookahstore.com.ua@gmail.com</a>'
          )
        );
        assert.match(
          html,
          /href="https:\/\/www.instagram.com\/hookahstore.ua\/"/
        );
      }
    }
  });
}

test("all eight info URLs are present in the generated sitemap", async () => {
  const { default: sitemap } = createLoader({
    "@/lib/sitemapSnapshot": { readSitemap: (load) => load() },
    "@/utils/seo/articleSitemap": { loadArticleSitemap: async () => [] },
    "@/lib/catalogProducts": {
      fetchSitemapProducts: async () => ({ uk: [], ru: [] })
    }
  })(resolve(src, "app/sitemapEntries.ts"));
  const entries = await sitemap();
  for (const locale of locales) {
    for (const path of Object.keys(pages)) {
      const matches = entries.filter(
        ({ url }) => url === `${base}/${locale}/${path}`
      );
      assert.equal(matches.length, 1, `${locale}/${path}`);
      assert.equal(matches[0].priority, 0.3);
      assert.equal(matches[0].changeFrequency, "monthly");
      assert.equal(matches[0].lastModified, undefined);
    }
  }
});

test("legacy info routes redirect permanently to Ukrainian", () => {
  const redirect = legacyRedirects.find(
    ({ source }) =>
      source.startsWith("/:section(") && source.endsWith("/:path*")
  );
  const match = getPathMatch(redirect.source, { removeUnnamedParams: true });
  for (const path of Object.keys(pages)) {
    assert.equal(match(`/${path}`).section, path);
    assert.equal(match(`/uk/${path}`), false);
    assert.equal(match(`/ru/${path}`), false);
  }
  assert.equal(redirect.destination, "/uk/:section/:path*");
  assert.equal(redirect.permanent, true);
});

test("a bare section without a locale redirects in one step without a trailing slash", () => {
  const index = legacyRedirects.findIndex(
    ({ source }) => source.startsWith("/:section(") && source.endsWith(")")
  );
  const nested = legacyRedirects.findIndex(({ source }) =>
    source.endsWith(")/:path*")
  );
  const redirect = legacyRedirects[index];
  assert.ok(index >= 0 && index < nested);
  const match = getPathMatch(redirect.source, { removeUnnamedParams: true });
  assert.equal(match("/hookah").section, "hookah");
  assert.equal(match("/hookah/karma"), false);
  assert.equal(match("/uk/hookah"), false);
  assert.equal(redirect.destination, "/uk/:section");
  assert.equal(redirect.permanent, true);
});

test("info page copy is not shipped in client messages", () => {
  const { pickClientMessages } = createLoader({})(
    resolve(src, "lib/clientMessages.ts")
  );
  for (const locale of locales) {
    assert.equal(pickClientMessages(messages[locale]).Pages, undefined);
  }
});

test("unsupported locale URLs, including /en/returns, reject rendering and metadata", async () => {
  const load = createLoader({
    "next-intl/server": {
      getTranslations: async () => () => "",
      unstable_setRequestLocale: () => {}
    },
    "@/componets/atoms/Icon": { Icon: () => null },
    "@/utils/navigation": { locales }
  });
  for (const path of Object.keys(pages)) {
    const page = load(resolve(src, `app/[locale]/${path}/page.tsx`));
    for (const locale of ["en", "de"]) {
      const args = { params: { locale } };
      await assert.rejects(
        page.default(args),
        isNotFound,
        `/${locale}/${path}`
      );
      await assert.rejects(page.generateMetadata(args), isNotFound);
    }
  }
});
