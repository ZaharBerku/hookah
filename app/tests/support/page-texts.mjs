// Every indexable listing, landing and info page with the SEO texts it renders from messages.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { appRequire, createLoader, src } from "./load-tsx.mjs";

const { createTranslator } = appRequire("next-intl");

const readJson = (path) =>
  JSON.parse(readFileSync(new URL(path, import.meta.url)));

export const LOCALES = ["uk", "ru"];
export const messages = Object.fromEntries(
  LOCALES.map((locale) => [locale, readJson(`../../messages/${locale}.json`)])
);

const translator = ({ locale, namespace }) =>
  createTranslator({
    locale,
    messages: messages[locale],
    namespace,
    onError: (error) => {
      throw error;
    }
  });

const load = createLoader({
  "next-intl/server": {
    getMessages: async ({ locale }) => messages[locale],
    getTranslations: async (options) => translator(options)
  }
});
const lib = (path) => load(resolve(src, path));
const { brandListingDescription } = lib("lib/brandListingDescription.ts");
const { brandListingHeading } = lib("lib/brandListingHeading.ts");
const { getBrandTexts } = lib("lib/brandTexts.ts");
const { listingCityMenu } = lib("lib/landingCityLinks.ts");
const { listingTypeTitle } = lib("lib/requireListingType.ts");
const listingCityTexts = async (locale, listing) =>
  (await listingCityMenu(locale, listing))?.sections;
const {
  CATALOG_LANDINGS,
  LANDING_SECTIONS,
  getCatalogLandingMessages,
  landingPath,
  sameCityLandings
} = lib("utils/catalog/catalogLandings.ts");
const {
  cityDeliveryBlock,
  citySelectionTexts,
  sameCityText,
  withDeliveryFacts
} = lib("utils/catalog/cityDelivery.ts");
const { landingsOf } = lib("utils/catalog/bong.ts");
const { isSubtypeOf, subtypeSlugs } = lib("utils/catalog/subtypes.ts");
const { hasTypePriceTitle, typeTextSections } = lib(
  "utils/catalog/listingType.ts"
);
const { fillSectionPrices } = lib("utils/catalog/textPrices.ts");
const { isUnbranded } = lib("utils/catalog/unbranded.ts");
const { INFO_PAGES } = lib("utils/seo/infoPages.ts");

// Audited products are grouped by parent URL. Subtype samples are constructed separately.
const { names, listings } = readJson("../fixtures/brand-listing-samples.json");
const LIVE_BRAND_PAGES = [
  ...new Set([
    ...readJson("../fixtures/brand-pages.json"),
    ...Object.keys(listings)
  ])
];

// Stand-ins for live catalog numbers.
const PRICES = {
  price: "500",
  min: "500",
  max: "5000",
  midLow: "1500",
  midHigh: "3000"
};

const PRICE_RANGE = { min: 500, max: 5000 };

const titleCase = (slug) =>
  slug.replace(
    /(^|-)(\w)/g,
    (_, dash, letter) => `${dash ? " " : ""}${letter.toUpperCase()}`
  );

const sectionTexts = (sections = []) =>
  sections.flatMap(({ paragraphs = [], items = [] }) => [
    ...paragraphs,
    ...items
  ]);

const introTexts = (intro = []) =>
  sectionTexts(fillSectionPrices([{ paragraphs: intro }], PRICE_RANGE));

const faqTexts = (faq = []) =>
  faq.flatMap(({ title, subtitle }) => [title, subtitle]);

const typesOf = (types) =>
  Object.entries(types).filter(([, entry]) => typeof entry.title === "string");

const withTextsOrLive = (brandTexts, prefix) => [
  ...new Set([
    ...Object.entries(brandTexts ?? {})
      .filter(([, entry]) => typeof entry === "object" && entry.faq)
      .map(([slug]) => slug),
    ...LIVE_BRAND_PAGES.filter(
      (path) =>
        path.startsWith(`${prefix}/`) &&
        path.split("/").length === prefix.split("/").length + 1
    ).map((path) => path.split("/").at(-1))
  ])
];

async function pagesOf(locale) {
  const all = messages[locale];
  const t = (namespace) => translator({ locale, namespace });
  const pages = [];
  const add = (path, { titles, descriptions, texts }) => {
    const clean = (list) => [...new Set(list.filter(Boolean))];
    pages.push({
      path: `/${path}`,
      titles: clean(titles),
      descriptions: clean(descriptions),
      texts: clean(texts)
    });
  };

  const categoryMeta = (namespace, entry = all[namespace]) => {
    const meta = t(`${namespace}.Metadata`);
    if (namespace === "Pod")
      return { titles: [meta("title")], descriptions: [meta("description")] };
    const keys = entry.Metadata;
    return {
      titles: [meta("titleWithPrice", PRICES), meta("title")],
      descriptions: [
        meta("descriptionWithPrice", PRICES),
        meta("description"),
        keys.descriptionWithRange && meta("descriptionWithRange", PRICES)
      ]
    };
  };

  const category = async (path, namespace, { sections } = {}) => {
    const meta = categoryMeta(namespace);
    add(path, {
      titles: meta.titles,
      descriptions: meta.descriptions,
      texts: [
        all[namespace].title,
        ...meta.descriptions.slice(0, 1),
        ...meta.titles.slice(0, 1),
        ...introTexts(all[namespace].Main.intro),
        ...sectionTexts(sections),
        ...faqTexts(all[namespace].Main.faq)
      ]
    });
  };

  const written = ({ title, Metadata, sections, delivery, faq, heading }) => [
    title,
    heading,
    Metadata?.title,
    Metadata?.description,
    ...sectionTexts(delivery),
    ...sectionTexts(sections),
    ...faqTexts(faq)
  ];

  // `namespace` marks the type pages whose title and description carry a price.
  const typePage = (path, entry, { extraSections, namespace } = {}) => {
    const { titles, descriptions } =
      namespace && hasTypePriceTitle(entry)
        ? categoryMeta(namespace, entry)
        : {
            titles: [entry.Metadata.title],
            descriptions: [entry.Metadata.description]
          };
    add(path, {
      titles,
      descriptions,
      texts: [
        ...introTexts(entry.intro),
        ...written({
          ...entry,
          Metadata: { title: titles[0], description: descriptions[0] },
          sections: fillSectionPrices(
            typeTextSections(entry) ?? [],
            PRICE_RANGE
          )
        }),
        ...sectionTexts(extraSections)
      ]
    });
  };

  add("", {
    titles: [all.Metadata.title],
    descriptions: [all.Metadata.description],
    texts: [
      all.Home.heading,
      all.Home.Main.title,
      all.Metadata.title,
      all.Metadata.description,
      ...faqTexts(all.Home.Main.faq)
    ]
  });

  await category("hookah", "Hookah", { sections: all.Hookah.Main.sections });
  await category("tobacco", "Tobacco", { sections: all.Tobacco.Main.sections });
  await category("coal", "Coal", { sections: all.Coal.Main.sections });
  await category("accessory", "Accessory", {
    sections: all.Accessory.Main.sections
  });
  await category("bong", "Bong", { sections: all.Bong.Main.sections });
  await category("pod", "Pod", { sections: all.Pod.Main.sections });

  for (const [path, page] of Object.entries(INFO_PAGES)) {
    const info = all.Pages[page];
    add(path, {
      titles: [info.metaTitle],
      descriptions: [info.metaDescription],
      texts: [
        info.title,
        info.metaTitle,
        info.metaDescription,
        // Rich-text tags such as <phone> wrap words the visitor reads.
        ...sectionTexts(info.sections).map((text) =>
          text.replace(/<\/?\w+>/g, "")
        )
      ]
    });
  }

  add("blog", {
    titles: [all.Blog.metaTitle],
    descriptions: [all.Blog.metaDescription],
    texts: [
      all.Blog.title,
      all.Blog.metaTitle,
      all.Blog.metaDescription,
      all.Blog.intro
    ]
  });

  for (const [type, entry] of typesOf(all.Coal.Types)) {
    typePage(`coal/${type}`, entry, { namespace: `Coal.Types.${type}` });
  }
  for (const [type, entry] of typesOf(all.Accessory.Types)) {
    typePage(`accessory/${type}`, entry, {
      namespace: `Accessory.Types.${type}`
    });
    for (const subtype of subtypeSlugs(type)) {
      if (entry.Subtypes?.[subtype]) {
        typePage(`accessory/${type}/${subtype}`, entry.Subtypes[subtype]);
      }
    }
  }
  for (const [category, types] of [
    ["bong", all.Bong.Types],
    ["pod", all.Pod.Types]
  ]) {
    for (const [type, entry] of typesOf(types)) {
      typePage(`${category}/${type}`, entry, {
        extraSections: await listingCityTexts(locale, { category, type }),
        namespace: category === "bong" ? `Bong.Types.${type}` : undefined
      });
    }
  }
  for (const [type] of typesOf(all.Bong.Types)) {
    for (const { slug } of landingsOf(type)) {
      typePage(`bong/${type}/${slug}`, all.Bong.Types[type].Landings[slug]);
    }
  }

  for (const landing of CATALOG_LANDINGS) {
    const texts = getCatalogLandingMessages(all, landing.section, landing.slug);
    if (!texts) continue;
    const entry = landing.city
      ? withDeliveryFacts(all, texts, landing.section, landing.slug)
      : texts;
    const { sections } = entry;
    // A city page also renders its selection line and the recorded delivery facts.
    const cityTexts = [];
    if (landing.city) {
      const block = cityDeliveryBlock(all, landing.section, landing.slug, {
        adultsOnly: LANDING_SECTIONS[landing.section].adultsOnly,
        linkedInFaq: true
      });
      const selection = landing.selection
        ? citySelectionTexts(all, landing.section, landing.slug)
        : undefined;
      cityTexts.push(
        selection?.subtitle,
        entry.selectionText,
        ...(block ? [block.title, ...block.items, block.note] : []),
        sameCityText(
          all,
          landing.slug,
          sameCityLandings(landing, all).map((other) => ({
            section: other.section,
            href: `/${locale}/${landingPath(other)}`
          }))
        )
      );
    } else if (landing.selection) {
      cityTexts.push(
        entry.selectionHeading,
        entry.selectionText,
        entry.selectionAll
      );
    }
    const { title: pricesTitle, ...prices } = entry.prices ?? {};
    const priceTexts = Object.values(prices)
      .filter(Boolean)
      .map((text) =>
        text.replace(/\{(\w+)\}/g, (match, key) => PRICES[key] ?? match)
      );
    add(landingPath(landing), {
      titles: [entry.Metadata.title],
      descriptions: [entry.Metadata.description],
      texts: [
        ...written({ ...entry, sections }),
        ...priceTexts,
        entry.shafts?.note,
        ...cityTexts
      ].filter(Boolean)
    });
  }

  const brand = async (
    path,
    namespace,
    name,
    { context, fallbackDescription, resolve, extra = [] }
  ) => {
    const brandTexts = await getBrandTexts(locale, namespace, name, context);
    const parts = path.split("/");
    const slug = parts.pop();
    const [category, type, subtype] = parts;
    const {
      title,
      titles,
      heading: plainHeading
    } = {
      title: brandTexts.title,
      heading: brandTexts.heading,
      ...resolve?.(brandTexts)
    };
    const heading = type
      ? await brandListingHeading({
          locale,
          category,
          type,
          subtype,
          slug,
          name,
          written: brandTexts.heading
        })
      : plainHeading;
    const sample = listings[path];
    assert.ok(sample, path);
    const text =
      category === "tobacco"
        ? brandTexts.description ?? fallbackDescription
        : await brandListingDescription({
            locale,
            category,
            heading,
            page: 1,
            type,
            subtype,
            slug,
            name:
              category === "accessory" ? nameOf(slug) : nameOf(slug, "inline"),
            written: brandTexts.description,
            list: {
              pagination: { total: sample.total },
              products: sample[locale]
                ? [{ attributes: { name: sample[locale] } }]
                : []
            }
          });
    const allTitles = titles ?? [title];
    add(path, {
      titles: allTitles,
      descriptions: [text],
      texts: [
        allTitles[0],
        heading,
        text,
        ...(brandTexts.hasFaq ? faqTexts(brandTexts.faq) : []),
        ...extra
      ]
    });
  };
  const nameOf = (slug, form = "name") =>
    isUnbranded(slug) ? t("Unbranded")(form) : names[slug] ?? titleCase(slug);
  const hookahMeta = t("Hookah.Metadata");
  for (const slug of withTextsOrLive(all.Hookah.Brands, "hookah")) {
    // The unbranded hookah listing is noindex.
    if (isUnbranded(slug)) continue;
    const name = nameOf(slug);
    const { kind = hookahMeta("brandKind"), alias } =
      all.Hookah.Brands[slug] ?? {};
    const values = {
      brand: name,
      kind: alias ? kind.toLocaleLowerCase(locale) : kind,
      alias,
      price: PRICES.price
    };
    const key = alias ? "brandTitleNamed" : "brandTitle";
    await brand(`hookah/${slug}`, `Hookah.Brands.${slug}`, name, {
      resolve: () => ({
        titles: [
          hookahMeta(key + "WithPrice", values),
          hookahMeta(key, values)
        ],
        heading: hookahMeta("brandHeading", {
          kind,
          brand: alias ? `${name} (${alias})` : name
        })
      })
    });
  }

  for (const slug of withTextsOrLive(all.Tobacco.Brands, "tobacco")) {
    const name = titleCase(slug);
    const citySections = await listingCityTexts(locale, {
      category: "tobacco",
      brandSlug: slug
    });
    await brand(`tobacco/${slug}`, `Tobacco.Brands.${slug}`, name, {
      context: all.Breadcrumb.tobacco,
      fallbackDescription: t("Tobacco.Brands")("description", { name }),
      extra: [
        ...introTexts(all.Tobacco.Brands[slug]?.intro),
        ...sectionTexts(all.Tobacco.Brands[slug]?.sections),
        ...sectionTexts(citySections)
      ]
    });
  }

  for (const path of LIVE_BRAND_PAGES.filter((item) =>
    item.startsWith("coal/")
  )) {
    const [, type, slug] = path.split("/");
    await brand(path, `Coal.Brands.${slug}`, nameOf(slug), {
      context: await listingTypeTitle(locale, "Coal", type)
    });
  }

  for (const [type, entry] of typesOf(all.Accessory.Types)) {
    const slugs = withTextsOrLive(entry.Brands, `accessory/${type}`);
    for (const slug of slugs.filter((item) => !isSubtypeOf(type, item))) {
      await brand(
        `accessory/${type}/${slug}`,
        `Accessory.Types.${type}.Brands.${slug}`,
        nameOf(slug, "inline"),
        { context: await listingTypeTitle(locale, "Accessory", type) }
      );
    }
    for (const subtype of subtypeSlugs(type)) {
      const subtypeEntry = entry.Subtypes?.[subtype];
      if (!subtypeEntry) continue;
      for (const slug of withTextsOrLive(
        subtypeEntry.Brands,
        `accessory/${type}/${subtype}`
      )) {
        await brand(
          `accessory/${type}/${subtype}/${slug}`,
          `Accessory.Types.${type}.Subtypes.${subtype}.Brands.${slug}`,
          nameOf(slug, "inline"),
          { context: subtypeEntry.title }
        );
      }
    }
  }

  for (const [category, types] of [
    ["bong", all.Bong.Types],
    ["pod", all.Pod.Types]
  ]) {
    for (const [type, entry] of typesOf(types)) {
      const namespace = `${category === "bong" ? "Bong" : "Pod"}.Types.${type}.Brands`;
      const texts = t(namespace);
      const landings = CATALOG_LANDINGS.map(landingPath);
      for (const slug of withTextsOrLive(entry.Brands, `${category}/${type}`)) {
        if (landings.includes(`${category}/${type}/${slug}`)) continue;
        const name = nameOf(slug, "inline");
        await brand(
          `${category}/${type}/${slug}`,
          `${namespace}.${slug}`,
          names[slug] ?? titleCase(slug),
          {
            resolve: ({ hasFaq, writtenTitle, title }) => ({
              title:
                hasFaq && (writtenTitle || category === "bong")
                  ? title
                  : texts("Metadata.title", { name })
            })
          }
        );
      }
    }
  }

  return pages;
}

export const pageTexts = async () =>
  Object.fromEntries(
    await Promise.all(
      LOCALES.map(async (locale) => [locale, await pagesOf(locale)])
    )
  );
