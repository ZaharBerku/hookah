import assert from "node:assert/strict";
import { resolve } from "node:path";

import {
  React,
  article,
  card,
  collection,
  defaultStrapi,
  jsonLd,
  messages,
  product,
  relation,
  render,
  setup
} from "./support/blog-pages.mjs";
import { guideTest } from "./support/guide-texts.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const plain = createLoader({});
const { GuideRuntime } = plain(
  resolve(src, "componets/organisms/GuideArticle/GuideRuntime.tsx")
);
const { resolveGuideLinks } = plain(resolve(src, "guides/links.ts"));
const { GUIDE_META } = plain(resolve(src, "guides/meta.ts"));

let locale;
let fragment;
let guideFaq;
const test = guideTest(
  "assembly",
  (text) => ({ locale, html: fragment, faq: guideFaq } = text)
);
const linkText = (guide) =>
  fragment.match(
    new RegExp(`<a class="related" href="guide:${guide}">([^<]+)</a>`)
  )[1];

// Runs as the parser reaches it, so the guide is never painted without its enhanced state.
const ENHANCE_FIRST =
  '<script>document.currentScript.parentElement.classList.add("enhanced")</script>';

const SLUG = "assembled-somewhere";
const SIBLINGS = new Map([
  ["water", "water-somewhere"],
  ["purge", "purge-somewhere"]
]);
const CMS_FAQ = [{ question: "A question of the CMS?", answer: "Its answer." }];
const cmsArticle = (guide, extra = {}) =>
  article(SLUG, {
    guide,
    category: "coal",
    metaTitle: "CMS meta title",
    body: "The body kept in the CMS.",
    cover: relation({
      url: "https://strapi-hookah-images.s3.us-east-1.amazonaws.com/cover.png",
      alternativeText: null,
      width: 1600,
      height: 900
    }),
    brands: collection([
      {
        name: "Cocobrico",
        slug: "cocobrico",
        categories: collection([{ name: "coal" }]),
        types: collection([
          { slugType: "kokosove", categories: collection([{ name: "coal" }]) }
        ])
      }
    ]),
    products: { data: [product("Coal product", "coal")] },
    faq: CMS_FAQ,
    ...extra
  });

// A component with hooks has to be rendered by React, not called as a function.
const stubs = { "./GuideRuntime": { GuideRuntime: React.memo(GuideRuntime) } };

const pages = (guide, extra = {}, extraStubs = {}) =>
  setup({
    extra: { ...stubs, ...extraStubs },
    strapi: {
      ...defaultStrapi,
      [locale]: [
        card(SLUG, { guide, category: "coal" }),
        ...[...SIBLINGS].map(([sibling, slug]) =>
          card(slug, { guide: sibling, category: "general" })
        ),
        card("ordinary-coal", { guide: null }),
        card("ordinary-hookah", { guide: null, category: "hookah" })
      ],
      details: {
        ...defaultStrapi.details,
        [locale]: { [SLUG]: cmsArticle(guide, extra) }
      }
    }
  }).detail;

const page = (guide, extraStubs) =>
  render(
    pages(guide, {}, extraStubs).default({ params: { locale, slug: SLUG } })
  );

const count = (html, pattern) => (html.match(pattern) || []).length;

test("an article that names a guide shows the guide in place of its own text", async () => {
  const html = await page("assembly");
  const resolved = resolveGuideLinks(fragment, SIBLINGS, locale);

  assert.equal(count(html, /data-blog-article/g), 1);
  assert.equal(count(html, /<[a-z]+ data-guide=/g), 1);
  assert.equal(count(html, /<h1\b/g), 1);
  assert.ok(
    html.includes(
      `<div data-guide="assembly">${ENHANCE_FIRST}${resolved}</div></article>`
    )
  );
  const style = html.match(
    /<article data-blog-article="true"><style>([\s\S]*?)<\/style><div data-guide=/
  );
  assert.ok(style[1].includes('[data-guide="assembly"]'));
  assert.equal(count(html, /<style/g), 1);

  for (const [guide, slug] of SIBLINGS) {
    assert.ok(
      html.includes(
        `<a class="related" href="/${locale}/blog/${slug}">${linkText(guide)}</a>`
      ),
      guide
    );
  }
  assert.doesNotMatch(html, /guide:/);
  assert.ok(!html.includes(linkText("heat")));

  const shown = html.slice(
    html.indexOf("<article data-blog-article"),
    html.indexOf("<section data-see-also")
  );
  assert.doesNotMatch(shown, /<time|<img|<picture|class="markdown/);
  assert.ok(!html.includes("The body kept in the CMS."));
  assert.ok(!html.includes("Title assembled-somewhere</h1>"));
  assert.ok(!html.includes(CMS_FAQ[0].question));
  assert.ok(!html.includes(`>${messages[locale].Blog.faq}</h2>`));
});

test("the script that marks a guide as enhanced is its first child and takes nothing from the CMS", async () => {
  const hostile = '</script><script>alert("cms")</script>';
  const html = await render(
    pages("assembly", {
      title: hostile,
      metaTitle: hostile,
      metaDescription: hostile,
      body: hostile,
      faq: [{ question: hostile, answer: hostile }]
    }).default({ params: { locale, slug: SLUG } })
  );
  const guide = html.slice(
    html.indexOf('<div data-guide="assembly">'),
    html.indexOf("</article>")
  );
  assert.ok(
    guide.startsWith(`<div data-guide="assembly">${ENHANCE_FIRST}<svg`)
  );
  assert.equal(count(guide, /<script/g), 1);
  assert.equal(count(html, /currentScript/g), 1);
  assert.doesNotMatch(guide, /alert/);
});

test("the blocks after a guide are the ones of any article, with the links of the guide", async () => {
  const html = await page("assembly");
  const seeAlso = html.match(/<section data-see-also[\s\S]*?<\/section>/)[0];
  const hrefs = (text) =>
    [...text.matchAll(/\]\((\/[^)]*)\)/g)].map(
      ([, href]) => `/${locale}${href}`
    );
  assert.deepEqual(
    [...seeAlso.matchAll(/<li>/g)].length,
    GUIDE_META.assembly.seeAlso.length
  );
  assert.deepEqual(
    [...seeAlso.matchAll(/href="([^"]+)"/g)].map(([, href]) => href),
    GUIDE_META.assembly.seeAlso.flatMap((key) =>
      hrefs(messages[locale].Blog.seeAlso.links[key])
    )
  );

  assert.ok(
    html.indexOf("</article>") < html.indexOf("<section data-see-also")
  );
  assert.ok(html.includes("Coal product"));
  assert.ok(html.includes(`href="/${locale}/coal/kokosove/cocobrico"`));
  assert.ok(html.includes(`>${messages[locale].Blog.related}</h2>`));
  const related = html.slice(
    html.indexOf(`>${messages[locale].Blog.related}</h2>`)
  );
  for (const slug of SIBLINGS.values()) {
    assert.ok(related.includes(`href="/${locale}/blog/${slug}"`), slug);
  }
  assert.ok(!related.includes(`href="/${locale}/blog/ordinary-coal"`));
});

test("the FAQ markup of a guide page repeats the questions the guide shows", async () => {
  const [faq] = jsonLd(await page("assembly")).filter(
    (data) => data["@type"] === "FAQPage"
  );
  assert.equal(faq.mainEntity.length, 4);
  assert.deepEqual(
    faq.mainEntity.map(({ name }) => name),
    guideFaq.map(({ question }) => question)
  );
  const types = jsonLd(await page("assembly")).map((data) => data["@type"]);
  assert.deepEqual(types.sort(), ["BlogPosting", "BreadcrumbList", "FAQPage"]);
});

test("an unknown guide, or a guide without this language, leaves an ordinary article", async () => {
  const ordinary = await page(null);
  assert.equal(await page("nonsense"), ordinary);
  assert.equal(await page("constructor"), ordinary);
  const untilRelated = (html) =>
    html.slice(0, html.indexOf(`>${messages[locale].Blog.related}</h2>`));
  const untranslated = await page("water", {
    "@/guides/content": { guideContent: () => null }
  });
  assert.equal(untilRelated(untranslated), untilRelated(ordinary));
  assert.ok(untranslated.includes(`href="/${locale}/blog/ordinary-hookah"`));

  assert.doesNotMatch(ordinary, /data-guide|<style|currentScript|enhanced/);
  assert.match(ordinary, /<article data-blog-article="true" class="mx-auto/);
  assert.ok(ordinary.includes("The body kept in the CMS."));
  assert.ok(ordinary.includes(CMS_FAQ[0].question));
  assert.equal(count(ordinary, /<h1\b/g), 1);
  const [faq] = jsonLd(ordinary).filter((data) => data["@type"] === "FAQPage");
  assert.deepEqual(
    faq.mainEntity.map(({ name }) => name),
    [CMS_FAQ[0].question]
  );
});

test("the metadata of a guide page comes from the CMS record", async () => {
  const args = { params: { locale, slug: SLUG } };
  const metadata = await pages("assembly").generateMetadata(args);
  assert.deepEqual(metadata, await pages(null).generateMetadata(args));
  assert.equal(metadata.title, "CMS meta title");
  assert.equal(metadata.description, `Description ${SLUG}`);
  assert.equal(metadata.openGraph.images[0].alt, `Title ${SLUG}`);
});
