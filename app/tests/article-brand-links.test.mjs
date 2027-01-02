import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import {
  article,
  collection,
  locales,
  messages,
  relation,
  render,
  setup
} from "./support/blog-pages.mjs";
import { appRequire, src } from "./support/load-tsx.mjs";

const { parse } = appRequire("next/dist/compiled/node-html-parser");
const { load } = setup({
  extra: {
    "@/lib/subtypes": {
      loadSubtypeBrands: async (_locale, _type, subtype) =>
        collection(
          { hlyniani: ["unltd", "yahya"], sylikonovi: ["yahya"] }[subtype]?.map(
            (slug) => ({ slug })
          ) ?? []
        ).data
    },
    "@/lib/productList": {
      getInitialProductList: async () => ({ pagination: { total: 35 } })
    }
  }
});
const { ArticlePage } = load(resolve(src, "componets/pages/ArticlePage.tsx"));

const brand = (name, slug, types, categories = ["accessory"]) => ({
  name,
  slug,
  categories: collection(categories.map((name) => ({ name }))),
  types: collection(
    types.map((slugType) => ({
      slugType,
      categories: collection([{ name: "accessory" }])
    }))
  )
});
const item = (id, slug, slugType, category = "accessory") => ({
  id: String(id),
  attributes: {
    name: slug,
    compositeId: `${id}-${slug}`,
    category: relation({ name: category }),
    brand: relation({ slug }),
    type: slugType ? relation({ slugType }) : null
  }
});

async function page(locale, slug, brands, products, extra = {}) {
  const html = await render(
    ArticlePage({
      locale,
      article: article(slug, {
        category: "accessory",
        brands: collection(brands),
        products: { data: products },
        ...extra
      }),
      related: []
    })
  );
  const doc = parse(html);
  const section = doc
    .querySelectorAll("section")
    .find((s) => s.querySelector("h2")?.text === messages[locale].Blog.brands);
  const links = (section?.querySelectorAll("a") ?? []).map((a) => [
    a.text,
    a.getAttribute("href")
  ]);
  return { links, doc };
}

const cleaners = "shchitky-ta-ochyshchuvachi";
const personal = "personalni-mundshtuki";
const hornet = brand(
  "Hornet",
  "hornet",
  ["shlangi", personal, "kalaudi", cleaners],
  ["hookah", "accessory"]
);
const yahya = brand(
  "YAHYA",
  "yahya",
  ["kalaudi", "kolbi", personal, "chasha", cleaners],
  ["hookah", "accessory"]
);
const storm = brand(
  "Storm Hookah",
  "storm",
  [personal, "mundshtuki", "kolbi", cleaners],
  ["hookah", "accessory"]
);
const unltd = brand("UNLTD", "unltd", [cleaners, "chasha", personal]);

for (const locale of locales) {
  const root = `/${locale}/accessory`;

  test(`${locale} personal mouthpieces keep brand order and the two descriptive links only once`, async () => {
    const { links, doc } = await page(
      locale,
      "personalnyi-mundshtuk",
      [
        yahya,
        storm,
        brand("Gusto Bowls", "gusto-bowls", ["chasha", personal]),
        unltd,
        hornet
      ],
      [
        item(2381, "storm", "mundshtuki"),
        item(2306, "hornet", personal),
        item(558, "gusto-bowls", personal),
        item(2311, "unltd", personal),
        item(577, "yahya", personal),
        item(1544, "storm", personal)
      ]
    );
    assert.deepEqual(links, [
      ["Storm Hookah", `${root}/personalni-mundshtuki/storm`],
      ["Gusto Bowls", `${root}/personalni-mundshtuki/gusto-bowls`],
      ["UNLTD", `${root}/personalni-mundshtuki/unltd`]
    ]);
    for (const slug of ["yahya", "hornet"]) {
      const selector = `a[href="${root}/personalni-mundshtuki/${slug}"]`;
      assert.equal(doc.querySelectorAll(selector).length, 1);
      assert.ok(doc.querySelector(`[data-see-also] ${selector}`));
    }
  });

  test(`${locale} the bowl guides distinguish single-material and mixed-material brands`, async () => {
    const { links } = await page(
      locale,
      "yaku-chashu-vybraty",
      [unltd, yahya],
      [item(2269, "unltd", "chasha"), item(2178, "yahya", "chasha")]
    );
    assert.deepEqual(links, [
      ["UNLTD", `${root}/chasha/hlyniani/unltd`],
      ["YAHYA", `${root}/chasha/yahya`]
    ]);
    const packing = await page(
      locale,
      "zapravka-dlia-kalianu",
      [yahya],
      [item(2173, "yahya", "chasha")],
      { category: "tobacco" }
    );
    assert.deepEqual(packing.links, [["YAHYA", `${root}/chasha/yahya`]]);
  });

  test(`${locale} a guide's existing material link wins after bowl canonicalization`, async () => {
    const href = `${root}/chasha/hlyniani/unltd`;
    const page = await ArticlePage({
      locale,
      article: article("yaku-chashu-vybraty", {
        category: "accessory",
        brands: collection([unltd]),
        products: { data: [item(2269, "unltd", "chasha")] }
      }),
      related: [],
      guide: {
        content: { id: "assembly", css: "", seeAlso: ["bowls"] },
        html: `<a class="related" href="${href}">Clay bowls</a>`
      }
    });
    const doc = parse(
      appRequire("react-dom/server").renderToStaticMarkup(page)
    );
    const links = doc.querySelectorAll(`a[href="${href}"]`);
    assert.deepEqual(
      links.map((a) => a.text),
      ["Clay bowls"]
    );
    assert.ok(!doc.querySelector(`a[href="${root}/chasha/unltd"]`));
  });

  test(`${locale} a diffuser must belong to the brand, even when another brand lists the same type`, async () => {
    const other = "inshi-aksesuary-dlia-kalianu";
    const { links } = await page(
      locale,
      "shcho-take-dyfuzor",
      [
        brand("Embery", "embery", ["shhipczi", other], ["accessory", "hookah"]),
        brand("Gorilla", "gorilla", ["kolbi", other]),
        brand("Hornet", "hornet", ["shlangi", other], ["hookah", "accessory"])
      ],
      [
        item(2329, "embery", other),
        item(2327, "gorilla", other),
        item(942, "hornet", null, "hookah"),
        item(2228, "embery", null, "hookah")
      ]
    );
    assert.deepEqual(links, [
      ["Embery", `${root}/inshi-aksesuary-dlia-kalianu/embery`],
      ["Gorilla", `${root}/inshi-aksesuary-dlia-kalianu/gorilla`],
      ["Hornet", `/${locale}/hookah/hornet`]
    ]);
  });

  test(`${locale} keep exact body and bold FAQ anchors without swallowing a separate brand or product`, async () => {
    const flasks = await page(
      locale,
      "yak-vybraty-kolbu",
      [yahya, storm],
      [item(343, "yahya", "kolbi"), item(1802, "storm", "kolbi")],
      {
        body: `[Storm flask](${root}/kolbi/storm/1802-storm)`,
        faq: [
          {
            question: "Which?",
            answer: `**[YAHYA flasks](${root}/kolbi/yahya)**`
          }
        ]
      }
    );
    assert.deepEqual(flasks.links, [["Storm Hookah", `${root}/kolbi/storm`]]);
    assert.equal(
      flasks.doc.querySelector(`strong a[href="${root}/kolbi/yahya"]`).text,
      "YAHYA flasks"
    );
    const heat = await page(
      locale,
      "shcho-take-kalaud",
      [hornet],
      [item(305, "hornet", "kalaudi")],
      { body: `[Hornet heat managers](${root}/kalaudi/hornet)` }
    );
    assert.deepEqual(heat.links, []);
    assert.equal(
      heat.doc.querySelectorAll(`a[href="${root}/kalaudi/hornet"]`).length,
      1
    );
    assert.ok(!heat.doc.text.includes(messages[locale].Blog.brands));
  });

  test(`${locale} cleaning guides prefer their featured supplies over hookahs`, async () => {
    const hookah = await page(
      locale,
      "yak-pochystyty-kalian",
      [storm, unltd, yahya, hornet],
      [
        item(1525, "storm", cleaners),
        item(1238, "unltd", cleaners),
        item(1237, "yahya", cleaners),
        item(1244, "hornet", cleaners)
      ],
      { category: "hookah" }
    );
    assert.deepEqual(hookah.links, [
      ["UNLTD", `${root}/shchitky-ta-ochyshchuvachi/unltd`],
      ["Hornet", `${root}/shchitky-ta-ochyshchuvachi/hornet`]
    ]);
    const bong = await page(
      locale,
      "yak-chystyty-bonh",
      [storm],
      [item(1522, "storm", cleaners)],
      { category: "general" }
    );
    assert.deepEqual(bong.links, []);
    assert.ok(
      bong.doc.querySelector(
        `[data-see-also] a[href="${root}/shchitky-ta-ochyshchuvachi/storm"]`
      )
    );
  });
}

test("unrelated, missing and cross-category relationships keep the original fallback", async () => {
  const wrongType = brand("Other", "other", ["shlangi", "kolbi"]);
  wrongType.types.data[1].attributes.categories = collection([
    { name: "coal" }
  ]);
  const { links } = await page(
    "uk",
    "yak-vybraty-kolbu",
    [
      yahya,
      wrongType,
      hornet,
      brand("Only hookahs", "only", ["kolbi"], ["hookah"])
    ],
    [
      item(1, "other", "kolbi"),
      item(2, "hornet", "kolbi"),
      item(3, "only", "kolbi"),
      item(4, "yahya", "kolbi", "coal"),
      item(5, "yahya", "chasha")
    ]
  );
  assert.deepEqual(links, [
    ["YAHYA", "/uk/accessory/kalaudi/yahya"],
    ["Other", "/uk/accessory/shlangi/other"],
    ["Hornet", "/uk/accessory/shlangi/hornet"],
    ["Only hookahs", "/uk/hookah/only"]
  ]);
  for (const slug of ["budova-kalianu", "unknown-guide"]) {
    const generic = await page(
      "uk",
      slug,
      [yahya, hornet],
      [item(343, "yahya", "kolbi"), item(305, "hornet", "kalaudi")],
      { category: "hookah" }
    );
    assert.deepEqual(generic.links, [
      ["YAHYA", "/uk/hookah/yahya"],
      ["Hornet", "/uk/hookah/hornet"]
    ]);
  }
});

test("store placeholders and removed tobacco brands are never article manufacturers", async () => {
  const { links } = await page(
    "uk",
    "shcho-take-kalaud",
    [
      brand("Unbranded", "hookah-store", ["kalaudi"]),
      brand("Flow", "flow", [], ["tobacco"])
    ],
    [item(310, "hookah-store", "kalaudi")]
  );
  assert.deepEqual(links, []);
});
