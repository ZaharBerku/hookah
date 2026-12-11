import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { test } from "node:test";
import { runInThisContext } from "node:vm";

import {
  parentShowsWholeSection,
  selectionProblems
} from "./support/landing-selections.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { createTranslator } = appRequire("next-intl");

const BASE = "https://hookahstore.com.ua";
const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);
const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/landing-selections.json", import.meta.url))
);

const LANDINGS_MODULE = "utils/catalog/catalogLandings.ts";
const registry = createLoader({})(resolve(src, LANDINGS_MODULE));
const { LANDING_SECTIONS, catalogLandingOf, getCatalogLandingMessages } =
  registry;
const { POD_CITIES } = createLoader({})(resolve(src, "utils/catalog/pod.ts"));
const { MIN_SELECTION_SIZE, SELECTION_SIZE } = createLoader({})(
  resolve(src, "utils/catalog/landingSelections.ts")
);

const MODELS = ["ELFX", "S360", "T360", "Eco Nano 2", "Eco Nano Pro"];
const catalog = fixture.catalog.pod;
const modelOf = (id) =>
  MODELS.findLast((model) => catalog[id]?.name.includes(model));
const idsOf = (city) =>
  catalogLandingOf("pod", city).selection.products.map(({ id }) => id);
const sameSet = (a, b) =>
  a.length === b.length && a.every((id) => b.includes(id));
const ownTexts = (locale, city) =>
  messages[locale].Pod.Types["pod-systemy"].Landings[city];
const links = (text) =>
  [...text.matchAll(/\]\(([^)]+)\)/g)].map(([, href]) => href);

// The registry with a section's indexable cities replaced, as the one config entry would do.
const withIndexable = (path, list, cities) => (code, options) =>
  runInThisContext(
    options.filename.endsWith(`${sep}catalogLandings.ts`)
      ? code.replace(
          new RegExp(
            `(path: "${path}",[\\s\\S]*?indexable: )(?:[\\w$]+\\.)?${list}\\b`
          ),
          `$1${JSON.stringify(cities)}`
        )
      : code,
    options
  );

// Other pod cities stay noindex until their pages have facts about the city itself.
const INDEXED = ["kyiv"];

test("only the Kyiv pod city page is indexable and every pod city lists its own subset of pod systems", () => {
  assert.deepEqual([...registry.indexableLandingCities("pod")], INDEXED);
  for (const city of POD_CITIES)
    assert.equal(
      catalogLandingOf("pod", city).indexable,
      INDEXED.includes(city),
      city
    );
  const all = Object.keys(catalog).map(Number);
  assert.equal(all.length, 24);
  for (const city of POD_CITIES) {
    const { selection } = catalogLandingOf("pod", city);
    assert.equal(selection.rule, undefined, city);
    const ids = idsOf(city);
    assert.equal(new Set(ids).size, ids.length, `${city} repeats a product`);
    assert.ok(ids.length >= MIN_SELECTION_SIZE, `${city}: ${ids.length}`);
    assert.ok(ids.length <= SELECTION_SIZE, `${city}: ${ids.length}`);
    assert.ok(ids.length < all.length, `${city} lists the whole type`);
    for (const id of ids) {
      assert.ok(modelOf(id), `${city} ${id} is not a pod system`);
      for (const locale of LOCALES)
        assert.ok(catalog[id].units[locale] > 0, `${city} ${id} ${locale}`);
    }
  }
});

test("pod city pages differ from each other and each opens with another model", () => {
  POD_CITIES.forEach((a, index) => {
    for (const b of POD_CITIES.slice(index + 1))
      assert.ok(!sameSet(idsOf(a), idsOf(b)), `${a} ${b}`);
  });
  const leads = POD_CITIES.map((city) => modelOf(idsOf(city)[0]));
  assert.equal(new Set(leads).size, POD_CITIES.length, leads.join(", "));
});

test("no pod city page repeats the product set of a pod landing or brand page", () => {
  const all = (model) =>
    Object.keys(catalog)
      .map(Number)
      .filter((id) => modelOf(id) === model);
  const pageSets = {
    "do-500-hrn": all("ELFX"),
    "z-ekranom": [...all("S360"), ...all("T360"), ...all("Eco Nano Pro")],
    "z-knopkoiu": [...all("S360"), ...all("T360")]
  };
  for (const brand of new Set(Object.values(catalog).map((p) => p.brand)))
    pageSets[brand] = Object.keys(catalog)
      .map(Number)
      .filter((id) => catalog[id].brand === brand);
  assert.deepEqual(Object.keys(pageSets).length, 6);
  for (const city of POD_CITIES)
    for (const [page, ids] of Object.entries(pageSets))
      assert.ok(!sameSet(idsOf(city), ids), `${city} repeats ${page}`);
});

test("pod city pages offer the courier exactly where hookah city pages do", () => {
  const { pod, hookah } = LANDING_SECTIONS;
  for (const city of POD_CITIES)
    assert.equal(
      pod.courierCities.includes(city),
      hookah.courierCities.includes(city),
      city
    );
  for (const locale of LOCALES)
    for (const city of POD_CITIES) {
      const { delivery } = getCatalogLandingMessages(
        messages[locale],
        "pod",
        city
      );
      const courier = messages[locale].Pod.CityPage.delivery.courier.replace(
        /\{(\w+)\}/g,
        (_, form) => ownTexts(locale, city)[form]
      );
      assert.equal(delivery[0].items[1], courier, `${locale} ${city}`);
    }
});

test("a pod city page shows its own title, sections and FAQ before the shared delivery block", () => {
  for (const locale of LOCALES)
    for (const city of POD_CITIES) {
      const own = ownTexts(locale, city);
      const entry = getCatalogLandingMessages(messages[locale], "pod", city);
      assert.deepEqual(entry.Metadata, own.Metadata, `${locale} ${city}`);
      assert.deepEqual(entry.faq, own.faq, `${locale} ${city}`);
      assert.deepEqual(
        entry.sections.slice(0, own.sections.length),
        own.sections,
        `${locale} ${city}`
      );
      assert.equal(entry.sections.length, own.sections.length + 1);
      assert.equal(entry.delivery.length, 1);
    }
});

test("a pod city page links the hookah page of its city only while that page is indexable", () => {
  const otherCities = (loaded, locale, city) =>
    loaded
      .getCatalogLandingMessages(messages[locale], "pod", city)
      .sections.at(-1);
  for (const locale of LOCALES)
    for (const city of POD_CITIES) {
      const section = otherCities(registry, locale, city);
      assert.equal(
        section.paragraphs.filter((text) => text.includes("{citiesOf}")).length,
        1
      );
      assert.ok(
        section.paragraphs.flatMap(links).includes(`/${locale}/hookah/${city}`),
        `${locale} ${city}`
      );
    }
  const closed = createLoader(
    {},
    withIndexable("hookah", "CITY_SLUGS", ["kyiv"])
  )(resolve(src, LANDINGS_MODULE));
  for (const locale of LOCALES)
    for (const city of POD_CITIES) {
      const hrefs = otherCities(closed, locale, city).paragraphs.flatMap(links);
      assert.equal(
        hrefs.includes(`/${locale}/hookah/${city}`),
        city === "kyiv",
        `${locale} ${city}`
      );
    }
});

const stub = () => null;
const connection = (total) => ({
  data: [],
  meta: { pagination: { page: 1, pageSize: 24, pageCount: 1, total } }
});
const operationOf = ({ query }) =>
  query.definitions.find(({ kind }) => kind === "OperationDefinition").name
    .value;
const card = (odId) => ({
  id: String(odId),
  attributes: {
    odId,
    compositeId: `${odId}-pod`,
    name: catalog[odId]?.name ?? `Pod ${odId}`,
    price: 700,
    discount: 0,
    numberOf: 10,
    category: { data: { attributes: { name: "pod" } } },
    brand: { data: { attributes: { slug: "vaporesso", name: "Vaporesso" } } }
  }
});
const pickedIds = (filters) =>
  filters?.and?.find((part) => part.odId?.in)?.odId.in ?? [];

const loadLanding = (loaderStubs = {}, evaluate) =>
  createLoader(
    {
      "@/componets/molecules/Head": { Head: stub },
      "@/componets/molecules/Breadcrumb": { Breadcrumb: stub },
      "@/componets/organisms/LandingSelection": { LandingSelection: stub },
      "@/componets/organisms/SectionFAQ": { SectionFAQ: stub },
      "@/componets/organisms/SectionText": { SectionText: stub },
      "@/componets/pages/ProductsPage": { ProductsPage: stub },
      "@/componets/pages/BrandPage": { BrandPage: stub },
      "next-intl/server": {
        getMessages: async ({ locale }) => messages[locale],
        getTranslations: async ({ locale, namespace }) =>
          createTranslator({ locale, namespace, messages: messages[locale] })
      },
      "next/navigation": {
        notFound: () => {
          throw new Error("NEXT_NOT_FOUND");
        }
      },
      "@/lib/server": {
        cachedQuery: async (request) => answer(request),
        getCachedQuery: async (request) => ({
          ...answer(request),
          loading: false
        })
      },
      ...loaderStubs
    },
    evaluate
  )(resolve(src, "lib/catalogLanding.tsx"));

function answer(request) {
  const picks = () => ({
    picked: { data: pickedIds(request.variables.picked).map(card) }
  });
  const answers = {
    GetLandingPicks: picks,
    GetLandingSelection: picks,
    GetProductsQuery: () => ({ products: connection(24) }),
    GetProductsRange: () => ({
      products: connection(24),
      counted: connection(24)
    })
  };
  const read = answers[operationOf(request)];
  assert.ok(read, `unexpected query ${operationOf(request)}`);
  return { data: read() };
}

const elementsOf = (node) =>
  !node || typeof node !== "object"
    ? []
    : Array.isArray(node)
      ? node.flatMap(elementsOf)
      : [node, ...elementsOf(node.props?.children)];

const pageSections = async (landing, locale, city) => {
  const page = await landing.catalogLandingPage("pod", city, {
    params: { locale },
    searchParams: {}
  });
  return elementsOf(page)
    .filter(({ props }) => props && "sections" in props)
    .flatMap(({ props }) => props.sections);
};

test("a pod city page shows its selection and links only the other indexable pod city pages", async (t) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
  const landing = loadLanding();
  for (const locale of LOCALES)
    for (const city of POD_CITIES) {
      const page = await landing.catalogLandingPage("pod", city, {
        params: { locale },
        searchParams: {}
      });
      const selection = elementsOf(page).find(
        ({ props }) => props && "products" in props && "all" in props
      );
      assert.deepEqual(
        selection.props.products.map(({ attributes }) => attributes.odId),
        idsOf(city),
        `${locale} ${city}`
      );
      assert.deepEqual(selection.props.all, {
        href: `/${locale}/pod/pod-systemy`,
        label: messages[locale].CityLandings.pod.all
      });
      const sections = await pageSections(landing, locale, city);
      const text = JSON.stringify(sections);
      assert.doesNotMatch(text, /\{cities\w*\}/, `${locale} ${city}`);
      const hrefs = sections.flatMap(({ paragraphs }) =>
        paragraphs.flatMap(links)
      );
      for (const other of POD_CITIES)
        assert.equal(
          hrefs.includes(`/${locale}/pod/pod-systemy/${other}`),
          INDEXED.includes(other) && other !== city,
          `${locale} ${city} -> ${other}`
        );
    }
});

test("a pod city page with no other indexable pod city drops the city sentence and keeps its section", async () => {
  const landing = loadLanding();
  for (const locale of LOCALES) {
    const sections = await pageSections(landing, locale, "kyiv");
    const last = sections.at(-1);
    assert.ok(last.paragraphs.length > 0, locale);
    for (const paragraph of last.paragraphs) {
      assert.ok(paragraph.trim(), locale);
      assert.doesNotMatch(
        paragraph,
        /pod-systemy\/(kharkiv|odesa|dnipro|lviv)/
      );
    }
  }
});

test("the pod hub and the pod systems page link only the indexable pod city pages", async () => {
  const cityLinks = createLoader({
    "next-intl/server": { getMessages: async ({ locale }) => messages[locale] }
  })(resolve(src, "lib/landingCityLinks.ts"));
  for (const locale of LOCALES) {
    const type = await cityLinks.listingCityTexts(locale, {
      category: "pod",
      type: "pod-systemy"
    });
    const hub = await cityLinks.withLandingCitySections(
      locale,
      "pod",
      messages[locale].Pod.Main.sections
    );
    for (const sections of [type, hub]) {
      const hrefs = sections.flatMap(({ paragraphs }) =>
        paragraphs.flatMap(links)
      );
      for (const city of POD_CITIES)
        assert.equal(
          hrefs.includes(`/${locale}/pod/pod-systemy/${city}`),
          INDEXED.includes(city),
          `${locale} ${city}`
        );
    }
  }
  const hubPage = readFileSync(
    resolve(src, "app/[locale]/pod/page.tsx"),
    "utf8"
  );
  assert.match(hubPage, /withLandingCitySections\(\s*locale,\s*"pod",/);
});

test("the selection check skips the parent's first page rule only while that page shows every pod system", () => {
  const parent = fixture.parentFirstPage.pod;
  for (const locale of LOCALES) {
    assert.equal(parent[locale].length, 24, locale);
    assert.ok(parentShowsWholeSection(catalog, parent[locale]), locale);
  }
  for (const city of POD_CITIES) {
    const found = selectionProblems(catalogLandingOf("pod", city), {
      catalog,
      parentFirstPage: parent
    });
    assert.deepEqual(found, { problems: [], warnings: [] }, city);
  }
  const lead = idsOf("kyiv")[0];
  const partial = Object.fromEntries(
    LOCALES.map((locale) => [
      locale,
      parent[locale].filter((id) => id !== idsOf("kyiv").at(-1))
    ])
  );
  assert.equal(parentShowsWholeSection(catalog, partial.uk), false);
  const { problems } = selectionProblems(catalogLandingOf("pod", "kyiv"), {
    catalog,
    parentFirstPage: partial
  });
  assert.ok(
    problems.some((problem) => problem.includes(`${lead} (#1)`)),
    problems.join("\n")
  );
  assert.equal(parentShowsWholeSection({}, []), false);
});
