// Records the catalog the city selections are tested against, or checks them against the live catalog.
//   node tests/fixtures/landing-selections.mjs [origin]                  record everything
//   node tests/fixtures/landing-selections.mjs --city swipe/poltava ...  record these cities' fill-ups or rule
//   node tests/fixtures/landing-selections.mjs --check [origin]          check the live catalog, write nothing
// A rule's candidates read is answered only by a deployment of the same code and only with the
// project's VERCEL_AUTOMATION_BYPASS_SECRET set here, which also opens a protected preview.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  FILL_CANDIDATES,
  LOCALES,
  fillCandidateFilters,
  fillRule,
  ruleRecording,
  ruleVariables,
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
const { GET_LANDING_CANDIDATES_QUERY } = load(
  resolve(src, "query/landingSelection.ts")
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
// One request a second: the CMS turns away bursts, and a busy one answers 503 for a while.
const pause = (ms = 1000) => new Promise((done) => setTimeout(done, ms));
const BUSY_WAITS_MS = [5000, 15000, 30000, 60000];
const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;

const run = async (query, variables, attempt = 0) => {
  await pause();
  const response = await fetch(`${origin}/api/graphql`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(bypass ? { "x-vercel-protection-bypass": bypass } : {})
    },
    body: JSON.stringify({ query: print(query), variables })
  });
  if (response.status === 403) {
    throw new Error(
      `${origin} does not allow this read; check against a deployment of this code with VERCEL_AUTOMATION_BYPASS_SECRET set`
    );
  }
  if (response.status === 503 && attempt < BUSY_WAITS_MS.length) {
    await response.body?.cancel();
    await pause(BUSY_WAITS_MS[attempt]);
    return run(query, variables, attempt + 1);
  }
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
const selectionLandings = (section) =>
  CATALOG_LANDINGS.filter(
    (landing) => landing.section === section && landing.selection
  );
const sections = Object.keys(LANDING_SECTIONS).filter(
  (section) => selectionLandings(section).length
);
const hasPicks = (section) =>
  selectionLandings(section).some(({ selection }) => selection.products.length);
const ruleLanding = (section) =>
  selectionLandings(section).find(({ selection }) => selection.rule);

const recordCatalog = async (section) => {
  const { category, type, brandSlug } = LANDING_SECTIONS[section];
  const base = buildListFilters({ category, type, brandSlug });
  const catalog = {};
  const parentFirstPage = {};
  for (const locale of LOCALES) {
    for (let start = 0; hasPicks(section); start += LIMIT) {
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

// Every city of a section reads the same candidates, so one recording serves them all.
const recordRule = async (section) => {
  const landing = ruleLanding(section);
  if (!landing) return null;
  const variables = ruleVariables(landing);
  for (const other of selectionLandings(section)) {
    if (JSON.stringify(ruleVariables(other)) !== JSON.stringify(variables))
      throw new Error(`${section} ${other.slug} reads other candidates`);
  }
  const { primary, secondary } = await run(
    GET_LANDING_CANDIDATES_QUERY,
    variables
  );
  return {
    ...ruleRecording(landing),
    recordedAt: new Date().toISOString(),
    primary: primary.data,
    secondary: odIds(secondary.data)
  };
};

const report = (snapshot) => {
  const problems = [];
  const warnings = [];
  for (const section of sections) {
    for (const landing of selectionLandings(section)) {
      const found = selectionProblems(landing, {
        catalog: snapshot.catalog[section] ?? {},
        candidates: snapshot.fills[section]?.[landing.slug]?.candidates,
        parentFirstPage: snapshot.parentFirstPage[section],
        rule: snapshot.rules?.[section]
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
    fills: {},
    rules: {}
  };
  for (const section of sections) {
    const recorded = await recordCatalog(section);
    if (hasPicks(section)) snapshot.catalog[section] = recorded.catalog;
    snapshot.parentFirstPage[section] = recorded.parentFirstPage;
    const fills = {};
    for (const landing of selectionLandings(section)) {
      const fill = await recordFill(landing);
      if (fill) fills[landing.slug] = fill;
    }
    if (Object.keys(fills).length) snapshot.fills[section] = fills;
    const rule = await recordRule(section);
    if (rule) snapshot.rules[section] = rule;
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
    if (landing.selection.rule) {
      snapshot.rules ??= {};
      snapshot.rules[section] = await recordRule(section);
      continue;
    }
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
