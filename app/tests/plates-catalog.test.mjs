import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { checkAccessoryFaq } from "./support/accessory-faq.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const type = "tarilki";
const path = `accessory/${type}`;
const brands = [
  ["yahya", "YAHYA"],
  ["kaya", "Kaya"],
  ["embery", "Embery"],
  ["karma", "Karma"],
  ["gorilla", "Gorilla"]
];

const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(
        new URL(`../messages/${locale}.json`, import.meta.url),
        "utf8"
      )
    )
  ])
);

const entries = createLoader({
  "@/utils/seo/sitemapLastmod": {
    listingEntry: (_index, locale, path) => ({ locale, path })
  }
})(resolve(src, "app/sitemapTypes.ts")).default(
  {},
  brands.map(([slug]) => ({
    attributes: {
      compositeId: `product-${slug}`,
      category: { data: { attributes: { name: "accessory" } } },
      type: { data: { attributes: { slugType: type } } },
      brand: { data: { attributes: { slug } } }
    }
  }))
);

test("plates have a menu entry with their brands in both languages", () => {
  for (const locale of ["uk", "ru"]) {
    const accessories = messages[locale].Nav.menu.find(
      ({ link }) => link === "/accessory"
    );
    const plates = accessories.list.find(({ link }) => link === `/${path}`);
    assert.ok(plates, locale);
    assert.equal(plates.name, messages[locale].Breadcrumb[type]);
    assert.deepEqual(
      plates.list,
      brands.map(([slug, name]) => ({ name, link: `/${path}/${slug}` }))
    );
  }
});

test("the plates page and its brand pages are in the sitemap", () => {
  for (const locale of ["uk", "ru"]) {
    assert.deepEqual(
      entries
        .filter(
          (entry) =>
            entry.locale === locale &&
            (entry.path === path || entry.path.startsWith(`${path}/`))
        )
        .map((entry) => entry.path)
        .sort(),
      [path, ...brands.map(([slug]) => `${path}/${slug}`)].sort()
    );
  }
});

test("the breadcrumb uses the localized plates type", async () => {
  const { createTranslator } = appRequire("next-intl");
  const { getBreadcrumbProps } = createLoader({
    "next-intl/server": {
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({ locale, namespace, messages: messages[locale] })
    }
  })(resolve(src, "utils/seo/breadcrumbs.ts"));
  for (const locale of ["uk", "ru"]) {
    const { items } = await getBreadcrumbProps(locale, [
      { slug: "accessory" },
      { slug: type }
    ]);
    assert.deepEqual(items.at(-1), {
      name: messages[locale].Breadcrumb[type],
      path: `/${locale}/${path}`
    });
  }
});

test("plates and their brands have localized titles and FAQ", () => {
  for (const locale of ["uk", "ru"]) {
    const texts = messages[locale].Accessory.Types[type];
    if (locale === "ru") {
      assert.doesNotMatch(JSON.stringify(texts), /[іїєґ]/iu);
    }
    assert.ok(texts.Metadata.title.trim());
    assert.ok(texts.Metadata.description.trim());
    assert.ok(texts.title.trim());
    checkAccessoryFaq(texts.faq, locale, type);
    assert.match(texts.Brands.description, /\{name\}/);
    assert.deepEqual(
      Object.keys(texts.Brands)
        .filter((key) => key !== "description")
        .sort(),
      brands.map(([slug]) => slug).sort()
    );

    for (const [slug, name] of brands) {
      const brand = texts.Brands[slug];
      assert.ok(brand.Metadata.title.includes(name));
      assert.ok(brand.title.includes(name));
      checkAccessoryFaq(brand.faq, locale, type, slug);
    }

    const titles = [
      texts.Metadata.title,
      ...brands.map(([slug]) => texts.Brands[slug].Metadata.title)
    ];
    assert.equal(new Set(titles).size, titles.length);
    const faqs = [
      ...texts.faq,
      ...brands.flatMap(([slug]) => texts.Brands[slug].faq)
    ];
    for (const item of faqs) {
      assert.ok(item.title.trim());
      assert.ok(item.subtitle.trim());
    }
    assert.equal(new Set(faqs.map(({ title }) => title)).size, faqs.length);
    assert.equal(
      new Set(faqs.map(({ subtitle }) => subtitle)).size,
      faqs.length
    );
  }
});
