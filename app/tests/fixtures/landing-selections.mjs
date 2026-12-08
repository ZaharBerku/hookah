// Regenerates landing-selections.json from a storefront: node tests/fixtures/landing-selections.mjs [origin]
// It records each city section's catalog, the first page of the section itself and every city selection
// as the live catalog resolves it, together with the selection definitions it was made from.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { appRequire, createLoader, src } from "../support/load-tsx.mjs";

const { print } = appRequire("graphql");
const load = createLoader({});
const { GET_PRODUCTS_RANGE_QUERY } = load(resolve(src, "query/schema.ts"));
const {
  CATALOG_LANDINGS,
  LANDING_SECTIONS,
  landingListFilters,
  landingSelectionFilters
} = load(resolve(src, "utils/catalog/catalogLandings.ts"));
const { buildListFilters } = load(resolve(src, "utils/catalog/filters.ts"));
const { fetchProductPage, listSplit } = load(
  resolve(src, "utils/catalog/productPage.ts")
);
const { orderSelection, LANDING_SELECTIONS } = load(
  resolve(src, "utils/catalog/landingSelections.ts")
);

const origin = process.argv[2] ?? "https://hookahstore.com.ua";
const LOCALES = ["uk", "ru"];
const LIMIT = 24;
const pause = () => new Promise((done) => setTimeout(done, 200));

const run = async (query, variables) => {
  await pause();
  const response = await fetch(`${origin}/api/graphql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: print(query), variables })
  });
  const { data, errors } = await response.json();
  if (errors) throw new Error(JSON.stringify(errors));
  return data;
};

const range = (locale, filters, start, sort) =>
  run(GET_PRODUCTS_RANGE_QUERY, {
    locale,
    filters,
    countFilters: filters,
    start,
    limit: LIMIT,
    ...(sort ? { sort } : {})
  });

const allProducts = async (locale, filters) => {
  const rows = [];
  for (let start = 0; ; start += LIMIT) {
    const { products } = await range(locale, filters, start);
    rows.push(...products.data);
    if (products.data.length < LIMIT) return rows;
  }
};

const odIds = (rows) => rows.map(({ attributes }) => attributes.odId);

const sections = Object.keys(LANDING_SELECTIONS);
const fixture = {
  origin,
  catalog: {},
  parentFirstPage: {},
  selections: {}
};

for (const section of sections) {
  const { category, type, brandSlug } = LANDING_SECTIONS[section];
  const base = buildListFilters({ category, type, brandSlug });
  const catalog = {};
  fixture.parentFirstPage[section] = {};
  for (const locale of LOCALES) {
    for (const { attributes } of await allProducts(locale, base)) {
      catalog[attributes.odId] ??= {
        name: attributes.name,
        brand: attributes.brand?.data?.attributes?.slug,
        units: {}
      };
      catalog[attributes.odId].units[locale] = attributes.numberOf ?? 0;
    }
    const firstPage = await fetchProductPage({
      run,
      locale,
      filters: base,
      split: listSplit(category)
    });
    fixture.parentFirstPage[section][locale] = odIds(firstPage.products);
  }
  fixture.catalog[section] = catalog;

  fixture.selections[section] = {};
  for (const landing of CATALOG_LANDINGS) {
    if (landing.section !== section || !landing.selection) continue;
    const { ids, picked, fill, sort } = landingSelectionFilters(landing);
    const resolved = {};
    for (const locale of LOCALES) {
      const listed = picked
        ? (await range(locale, picked, 0)).products.data
        : [];
      const filled = fill
        ? (await range(locale, fill, 0, sort)).products.data
        : [];
      resolved[locale] = odIds(orderSelection(ids, listed, filled));
    }
    fixture.selections[section][landing.slug] = {
      definition: landing.selection,
      listFilters: landingListFilters(landing),
      resolved
    };
  }
}

writeFileSync(
  new URL("./landing-selections.json", import.meta.url),
  `${JSON.stringify(fixture, null, 2)}\n`
);
for (const section of sections) {
  for (const [city, { resolved }] of Object.entries(
    fixture.selections[section]
  )) {
    console.log(
      section,
      city,
      LOCALES.map((locale) => `${locale} ${resolved[locale].length}`).join(", ")
    );
  }
}
