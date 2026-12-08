// Records the catalog the city selections are tested against, or checks them against the live catalog.
//   node tests/fixtures/landing-selections.mjs [origin]                  record everything
//   node tests/fixtures/landing-selections.mjs --city swipe/poltava ...  record these cities' fill-ups
//   node tests/fixtures/landing-selections.mjs --check [origin]          check the live catalog, write nothing
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  FILL_CANDIDATES,
  LOCALES,
  fillCandidateFilters,
  fillRule,
  selectionProblems
} from "../support/landing-selections.mjs";
import { appRequire, createLoader, src } from "../support/load-tsx.mjs";

const { print } = appRequire("graphql");
const load = createLoader({});
const { GET_PRODUCTS_RANGE_QUERY } = load(resolve(src, "query/schema.ts"));
const { CATALOG_LANDINGS, LANDING_SECTIONS } = load(
  resolve(src, "utils/catalog/catalogLandings.ts")
);
const { buildListFilters } = load(resolve(src, "utils/catalog/filters.ts"));
const { fetchProductPage, listSplit } = load(
  resolve(src, "utils/catalog/productPage.ts")
);
const { LANDING_SELECTIONS } = load(
  resolve(src, "utils/catalog/landingSelections.ts")
);

const FIXTURE = new URL("./landing-selections.json", import.meta.url);
const args = process.argv.slice(2);
const check = args.includes("--check");
const cities = args.flatMap((arg, index) =>
  args[index - 1] === "--city" ? arg.split(",") : []
);
const origin =
  args.find(
    (arg, index) => !arg.startsWith("--") && args[index - 1] !== "--city"
  ) ?? "https://hookahstore.com.ua";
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
  if (errors || !data) {
    throw new Error(`${response.status} ${JSON.stringify(errors)}`);
  }
  return data;
};

const range = (locale, filters, start, limit = LIMIT, sort) =>
  run(GET_PRODUCTS_RANGE_QUERY, {
    locale,
    filters,
    countFilters: filters,
    start,
    limit,
    ...(sort ? { sort } : {})
  });

const odIds = (rows) => rows.map(({ attributes }) => attributes.odId);
const sections = Object.keys(LANDING_SELECTIONS);
const selectionLandings = (section) =>
  CATALOG_LANDINGS.filter(
    (landing) => landing.section === section && landing.selection
  );

const recordCatalog = async (section) => {
  const { category, type, brandSlug } = LANDING_SECTIONS[section];
  const base = buildListFilters({ category, type, brandSlug });
  const catalog = {};
  const parentFirstPage = {};
  for (const locale of LOCALES) {
    for (let start = 0; ; start += LIMIT) {
      const { products } = await range(locale, base, start);
      for (const { attributes } of products.data) {
        catalog[attributes.odId] ??= {
          name: attributes.name,
          brand: attributes.brand?.data?.attributes?.slug,
          units: {}
        };
        catalog[attributes.odId].units[locale] = attributes.numberOf ?? 0;
      }
      if (products.data.length < LIMIT) break;
    }
    const firstPage = await fetchProductPage({
      run,
      locale,
      filters: base,
      split: listSplit(category)
    });
    parentFirstPage[locale] = odIds(firstPage.products);
  }
  return { catalog, parentFirstPage };
};

const recordFill = async (landing) => {
  const query = fillCandidateFilters(landing);
  if (!query) return null;
  const candidates = {};
  for (const locale of LOCALES) {
    candidates[locale] = [];
    for (let start = 0; start < FILL_CANDIDATES; start += LIMIT) {
      const { products } = await range(
        locale,
        query.filters,
        start,
        LIMIT,
        query.sort
      );
      candidates[locale].push(...odIds(products.data));
      if (products.data.length < LIMIT) break;
    }
  }
  return {
    rule: fillRule(landing),
    recordedAt: new Date().toISOString(),
    candidates
  };
};

const report = (snapshot) => {
  const problems = [];
  const warnings = [];
  for (const section of sections) {
    for (const landing of selectionLandings(section)) {
      const found = selectionProblems(landing, {
        catalog: snapshot.catalog[section],
        candidates: snapshot.fills[section]?.[landing.slug]?.candidates,
        parentFirstPage: snapshot.parentFirstPage[section]
      });
      problems.push(...found.problems);
      warnings.push(...found.warnings);
    }
  }
  return { problems, warnings };
};

const recordAll = async () => {
  const snapshot = {
    origin,
    recordedAt: new Date().toISOString(),
    catalog: {},
    parentFirstPage: {},
    fills: {}
  };
  for (const section of sections) {
    const recorded = await recordCatalog(section);
    snapshot.catalog[section] = recorded.catalog;
    snapshot.parentFirstPage[section] = recorded.parentFirstPage;
    snapshot.fills[section] = {};
    for (const landing of selectionLandings(section)) {
      const fill = await recordFill(landing);
      if (fill) snapshot.fills[section][landing.slug] = fill;
    }
  }
  return snapshot;
};

const recordCities = async () => {
  if (!existsSync(FIXTURE)) throw new Error("Record the whole fixture first");
  const snapshot = JSON.parse(readFileSync(FIXTURE, "utf8"));
  for (const city of cities) {
    const [section, slug] = city.split("/");
    const landing = selectionLandings(section).find(
      (entry) => entry.slug === slug
    );
    if (!landing) throw new Error(`No city selection ${city}`);
    const fill = await recordFill(landing);
    snapshot.fills[section] ??= {};
    if (fill) snapshot.fills[section][slug] = fill;
    else delete snapshot.fills[section][slug];
  }
  return snapshot;
};

const snapshot = check
  ? await recordAll()
  : cities.length
    ? await recordCities()
    : await recordAll();
const { problems, warnings } = report(snapshot);
for (const warning of warnings) console.warn(`warning: ${warning}`);
if (check) {
  if (problems.length) {
    console.error(
      `${problems.length} problems with the city selections on ${origin}:`
    );
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }
  console.log(`The city selections on ${origin} have no problems.`);
} else {
  writeFileSync(FIXTURE, `${JSON.stringify(snapshot, null, 2)}\n`);
  console.log(
    `Recorded ${FIXTURE.pathname}${problems.length ? `; ${problems.length} problems, run --check` : ""}`
  );
}
