import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { isLiveRoute } from "./support/live-routes.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { createTranslator } = appRequire("next-intl");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { micromark } = await import("micromark");

const locales = ["uk", "ru"];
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
const BUY_HOOKAH = { uk: "купити кальян", ru: "купить кальян" };

// Known brand listings, indexable or not.
const brandPages = new Set(
  JSON.parse(
    readFileSync(
      new URL("./fixtures/brand-pages.json", import.meta.url),
      "utf8"
    )
  )
);
const pathOf = (locale, href) => href.slice(`/${locale}/`.length);

const HOOKAH_ARTICLES = [
  "budova-kalianu",
  "personalnyi-mundshtuk",
  "shcho-take-kalaud",
  "yak-pochystyty-kalian",
  "yak-rozpalyty-vuhillia",
  "yak-vybraty-kalian",
  "yak-vybraty-kolbu",
  "yak-zibraty-kalian",
  "yake-vuhillia-vybraty",
  "yaku-chashu-vybraty",
  "zapravka-dlia-kalianu",
  "kalian-bez-nikotynu",
  "yak-kuryty-kalian",
  "chomu-kalian-ne-tiahne",
  "elektronnyi-kalian",
  "yak-zrobyty-kalian",
  "shcho-take-dyfuzor"
];
const BONG_ARTICLES = [
  "yak-vybraty-bonh",
  "rozmir-shlifa-bonha",
  "yak-vybraty-hrynder",
  "yak-chystyty-bonh",
  "perkolyator-u-bonhu",
  "shcho-take-vodnyk",
  "yak-vybraty-trubku",
  "hrynder-svoimy-rukamy"
];
const POD_ARTICLES = [
  "yaku-pod-systemu-kupyty",
  "vaporesso-eco-nano-2-chy-pro",
  "elf-bar-elfx-kartrydzhi",
  "yak-zapravyty-podik",
  "shcho-take-podik",
  "skilky-koshtuie-podik"
];
const ALL_ARTICLES = [...HOOKAH_ARTICLES, ...BONG_ARTICLES, ...POD_ARTICLES];
const POD_COPY_BAN =
  /(?<![\p{L}\p{N}])(?:(?:купи|купіть|купите|(?:хіт|хит)(?:и|ы|ів|ов|а|у|ом)?)(?![\p{L}\p{N}])|купуй|замовляй|знижк|скидк|акці(?!з)|акци(?!з)|найкращ|лучш|наилучш|вигідн|выгодн|шкод|шкідл|нешкідл|безшкідл|вред|безвредн|здоров|дешев|недорог|бонус|безпечн|безопасн)/iu;

test("the pod copy ban catches urging and promo words, not infinitives", () => {
  for (const banned of [
    "Купуй зараз",
    "купіть під",
    "Купите устройство",
    "купи сьогодні",
    "замовляйте",
    "знижка 10%",
    "скидки",
    "акція",
    "акции",
    "хіт продажів",
    "хиты",
    "хітом сезону",
    "найкращий",
    "лучший",
    "наилучший",
    "вигідно",
    "выгодно",
    "дешево",
    "недорого",
    "менш шкідливий",
    "безвредный",
    "вред",
    "шкода",
    "здоров’я",
    "бонус",
    "безпечний",
    "безопасный"
  ]) {
    assert.match(banned, POD_COPY_BAN, banned);
  }
  for (const allowed of [
    "купити под-систему",
    "Купить под-систему",
    "пошкоджений картридж",
    "повреждённый картридж",
    "хитрость",
    "акциз",
    "покупка"
  ]) {
    assert.doesNotMatch(allowed, POD_COPY_BAN, allowed);
  }
});

const TOPIC_LINKS = {
  "personalnyi-mundshtuk": "accessory/personalni-mundshtuki",
  "shcho-take-kalaud": "accessory/kalaudi",
  "yak-rozpalyty-vuhillia": "coal",
  "yak-vybraty-kolbu": "accessory/kolbi",
  "yake-vuhillia-vybraty": "coal",
  "yaku-chashu-vybraty": "accessory/chasha",
  "zapravka-dlia-kalianu": "tobacco",
  "kalian-bez-nikotynu": "tobacco",
  "yak-vybraty-hrynder": "bong/hryndery",
  "yak-vybraty-bonh": "bong/bonhy",
  "rozmir-shlifa-bonha": "bong/shlify",
  "yak-chystyty-bonh": "bong/bonhy",
  "perkolyator-u-bonhu": "bong/bonhy",
  "shcho-take-vodnyk": "bong/bonhy",
  "yak-vybraty-trubku": "bong/trubky",
  "yaku-pod-systemu-kupyty": "pod/pod-systemy",
  "vaporesso-eco-nano-2-chy-pro": "pod/pod-systemy",
  "elf-bar-elfx-kartrydzhi": "pod/kartrydzhi",
  "yak-zapravyty-podik": "pod/kartrydzhi",
  "shcho-take-dyfuzor": "accessory",
  "shcho-take-podik": "pod/pod-systemy",
  "skilky-koshtuie-podik": "pod/pod-systemy",
  "hrynder-svoimy-rukamy": "bong/hryndery"
};

const CATEGORY_TARGETS = [
  "hookah",
  "bong",
  "accessory/chasha",
  "tobacco",
  "coal"
];
// Each page was checked in both locales to answer 200, be indexable and have products in stock.
const BRAND_LINKS = {
  "yak-pochystyty-kalian": [
    "accessory/shchitky-ta-ochyshchuvachi/storm",
    "accessory/shchitky-ta-ochyshchuvachi/yahya"
  ],
  "personalnyi-mundshtuk": [
    "accessory/personalni-mundshtuki/yahya",
    "accessory/personalni-mundshtuki/hornet"
  ],
  "yak-vybraty-bonh": ["bong/bonhy/amsterdam", "bong/bonhy/boost"],
  "rozmir-shlifa-bonha": ["bong/shlify/grace-glass", "bong/shlify/amsterdam"],
  "yak-vybraty-hrynder": ["bong/hryndery/champ-high", "bong/hryndery/mistiq"],
  "yak-chystyty-bonh": [
    "accessory/shchitky-ta-ochyshchuvachi/storm",
    "bong/shlify/boost"
  ],
  "perkolyator-u-bonhu": ["bong/bonhy/grace-glass", "bong/bonhy/mistiq"],
  "shcho-take-vodnyk": ["bong/bonhy/mistiq", "bong/shlify/amsterdam"],
  "yak-vybraty-trubku": ["bong/trubky/amsterdam", "bong/hryndery/mistiq"],
  "yak-zapravyty-podik": [
    "pod/pod-systemy/elf-bar",
    "pod/pod-systemy/vaporesso"
  ]
};
const checkedBrandPages = new Set(Object.values(BRAND_LINKS).flat());
const isLiveLink = (locale, href) =>
  isLiveRoute(messages[locale], href) ||
  checkedBrandPages.has(pathOf(locale, href));

// Brand pages the article's own FAQ in the CMS already links.
const FAQ_BRAND_LINKS = {
  "yak-vybraty-trubku": ["bong/trubky/mistiq", "bong/trubky/champ-high"]
};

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
      })
  },
  "@/utils/navigation": { locales },
  "@/utils/seo/breadcrumbs": { getBreadcrumbProps: async () => ({}) },
  "@/componets/molecules/Breadcrumb": { Breadcrumb: () => null },
  "@/componets/atoms/Icon": { Icon: () => null },
  "@/componets/organisms/ProductList": { ProductList: () => null },
  "@/lib/articleBrandHomes": {
    articleBrandHomes: async (_locale, links) => links
  },
  micromark: { micromark }
});
const { ArticlePage } = load(resolve(src, "componets/pages/ArticlePage.tsx"));
const { SEE_ALSO_ARTICLES, SEE_ALSO_LINKS, articleSeeAlso } = load(
  resolve(src, "utils/seo/articleSeeAlso.ts")
);

const article = (slug, category = "hookah") => ({
  slug,
  title: `Title ${slug}`,
  excerpt: null,
  cover: null,
  category,
  publishedOn: "2026-11-20",
  updatedAt: "2026-11-20T12:00:00.000Z",
  metaTitle: null,
  metaDescription: "Description",
  body: "Intro\n\n## Section",
  brands: { data: [] },
  products: { data: [] },
  faq: [],
  localizations: []
});

const expand = async (node) => {
  if (Array.isArray(node)) return Promise.all(node.map(expand));
  if (!React.isValidElement(node)) return node;
  if (typeof node.type === "function" && !node.type.prototype?.render) {
    const rendered = await expand(await node.type(node.props));
    return node.key === null
      ? rendered
      : React.createElement(React.Fragment, { key: node.key }, rendered);
  }
  const { children } = node.props;
  if (children === undefined) return node;
  const expanded = await expand(children);
  return Array.isArray(children)
    ? React.cloneElement(node, undefined, ...expanded)
    : React.cloneElement(node, undefined, expanded);
};

const seeAlso = async (locale, slug, category) => {
  const html = renderToStaticMarkup(
    await expand(
      ArticlePage({ locale, article: article(slug, category), related: [] })
    )
  );
  const block = html.match(/<section data-see-also[^>]*>[\s\S]*?<\/section>/);
  assert.ok(block, `${locale}/${slug} has no see-also block`);
  const links = [
    ...block[0].matchAll(/<a [^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)
  ].map(([, href, text]) => ({ href, text }));
  return { html: block[0], links };
};

test("every see-also link has copy with one live same-locale link in both locales", () => {
  for (const locale of locales) {
    const copy = messages[locale].Blog.seeAlso;
    assert.equal(typeof copy.title, "string");
    assert.deepEqual(
      Object.keys(copy.links).sort(),
      [...SEE_ALSO_LINKS].sort()
    );
    const anchors = Object.values(copy.links).map((text) => {
      const found = [...text.matchAll(/\[([^\]]+)\]\((\/[^)]*)\)/g)];
      assert.equal(found.length, 1, text);
      const [, anchor, path] = found[0];
      assert.ok(isLiveLink(locale, `/${locale}${path}`), path);
      assert.doesNotMatch(anchor, /^(тут|здесь|детальніше|подробнее)$/i);
      return anchor;
    });
    assert.equal(new Set(anchors).size, anchors.length);
  }
});

test("the slug map covers exactly the published articles with 2-5 links each", () => {
  assert.deepEqual([...SEE_ALSO_ARTICLES].sort(), [...ALL_ARTICLES].sort());
  for (const slug of SEE_ALSO_ARTICLES) {
    const links = articleSeeAlso(slug, "general");
    assert.ok(links.length >= 2 && links.length <= 5, slug);
    assert.equal(new Set(links).size, links.length, slug);
  }
});

test("every known article is a live blog route in both locales", () => {
  for (const locale of locales) {
    for (const slug of ALL_ARTICLES) {
      assert.ok(
        isLiveRoute(messages[locale], `/${locale}/blog/${slug}`),
        `${locale}/${slug}`
      );
    }
  }
});

test("every known article renders a see-also block of live links of its own locale", async () => {
  for (const locale of locales) {
    for (const slug of ALL_ARTICLES) {
      const { html, links } = await seeAlso(locale, slug);
      assert.match(html, /<h2[^>]*>/);
      assert.ok(links.length >= 2, `${locale}/${slug}`);
      assert.equal(new Set(links.map(({ text }) => text)).size, links.length);
      for (const { href } of links) {
        assert.ok(href.startsWith(`/${locale}/`), href);
        assert.ok(isLiveLink(locale, href), `${href} is not live`);
      }
      if (TOPIC_LINKS[slug]) {
        assert.ok(
          links.some(({ href }) => href === `/${locale}/${TOPIC_LINKS[slug]}`),
          `${locale}/${slug} misses its topic link`
        );
      }
    }
  }
});

test("hookah articles link the hookah catalog with a buying anchor", async () => {
  for (const locale of locales) {
    for (const slug of HOOKAH_ARTICLES) {
      const { links } = await seeAlso(locale, slug);
      assert.ok(
        links.some(
          ({ href, text }) =>
            href === `/${locale}/hookah` && text === BUY_HOOKAH[locale]
        ),
        `${locale}/${slug}`
      );
    }
  }
});

test("bong and grinder articles link the bong section and not hookahs", async () => {
  for (const locale of locales) {
    for (const slug of BONG_ARTICLES) {
      const { links } = await seeAlso(locale, slug);
      assert.ok(links.some(({ href }) => href === `/${locale}/bong`));
      assert.ok(
        links.every(({ href }) => !href.startsWith(`/${locale}/hookah`)),
        `${locale}/${slug}`
      );
    }
  }
});

test("pod articles link pod sections only, with neutral copy", async () => {
  for (const locale of locales) {
    for (const slug of POD_ARTICLES) {
      const { html, links } = await seeAlso(locale, slug);
      assert.ok(
        links.some(({ href }) => href === `/${locale}/pod`),
        slug
      );
      assert.ok(
        links.every(({ href }) => href.startsWith(`/${locale}/pod`)),
        `${locale}/${slug}`
      );
      assert.doesNotMatch(html, POD_COPY_BAN, `${locale}/${slug}`);
    }
  }
});

test("articles on branded goods link the live pages of those brands by name", async () => {
  for (const locale of locales) {
    for (const [slug, paths] of Object.entries(BRAND_LINKS)) {
      const { links } = await seeAlso(locale, slug);
      const destinations = links.map(({ href }) => pathOf(locale, href));
      assert.equal(new Set(destinations).size, links.length);
      for (const path of paths) {
        const link = links[destinations.indexOf(path)];
        assert.ok(link, `${locale}/${slug} misses ${path}`);
        assert.ok(brandPages.has(path), path);
        const brand = path.split("/").at(-1).replaceAll("-", " ");
        assert.ok(link.text.toLowerCase().includes(brand), link.text);
      }
      const counted = destinations.filter(
        (path) => CATEGORY_TARGETS.includes(path) || checkedBrandPages.has(path)
      );
      assert.ok(counted.length >= 2, `${locale}/${slug}`);
    }
  }
});

test("a see-also block does not repeat the brand pages its article links in the FAQ", async () => {
  for (const locale of locales) {
    for (const [slug, paths] of Object.entries(FAQ_BRAND_LINKS)) {
      const { links } = await seeAlso(locale, slug);
      const repeated = links
        .map(({ href }) => pathOf(locale, href))
        .filter((path) => paths.includes(path));
      assert.deepEqual(repeated, [], `${locale}/${slug}`);
    }
  }
});

test("a link leads to one page in both locales and a brand line serves one article", () => {
  const [uk, ru] = locales.map((locale) =>
    Object.fromEntries(
      Object.entries(messages[locale].Blog.seeAlso.links).map(([key, text]) => [
        key,
        text.match(/\]\(\/([^)]*)\)/)[1]
      ])
    )
  );
  assert.deepEqual(ru, uk);
  const brandKeys = Object.keys(uk).filter((key) => brandPages.has(uk[key]));
  assert.equal(brandKeys.length, Object.values(BRAND_LINKS).flat().length);
  for (const key of brandKeys) {
    const users = SEE_ALSO_ARTICLES.filter((slug) =>
      articleSeeAlso(slug, "general").includes(key)
    );
    assert.equal(users.length, 1, key);
    assert.ok(BRAND_LINKS[users[0]]?.includes(uk[key]), key);
  }
});

test("an unknown article falls back to the hookah catalog plus its category", async () => {
  assert.deepEqual(articleSeeAlso("new-article", "general"), ["hookah"]);
  assert.deepEqual(articleSeeAlso("new-article", "coal"), ["hookah", "coal"]);
  assert.deepEqual(articleSeeAlso("toString", "unknown"), ["hookah"]);
  for (const locale of locales) {
    const { links } = await seeAlso(locale, "new-article", "accessory");
    assert.deepEqual(
      links.map(({ href }) => href),
      [`/${locale}/hookah`, `/${locale}/accessory`]
    );
    assert.equal(links[0].text, BUY_HOOKAH[locale]);
  }
});
