// Resolves city selections against a recorded or live catalog the way the storefront query does.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createLoader, src } from "./load-tsx.mjs";

const load = createLoader({});
const { LANDING_SECTIONS, landingListFilters, landingSelectionFilters } = load(
  resolve(src, "utils/catalog/catalogLandings.ts")
);
const {
  FILL_MIN_UNITS,
  MIN_SELECTION_SIZE,
  orderSelection,
  ruleSelection,
  selectionFilters,
  shownPrice
} = load(resolve(src, "utils/catalog/landingSelections.ts"));
const { landingCandidatesVariables } = load(
  resolve(src, "query/landingSelection.ts")
);

export const LOCALES = ["uk", "ru"];
export const FIRST_ROWS = 8;
export const FILL_CANDIDATES = 48;
// A rule page below this many cards is reported, though it still renders.
export const RULE_CARDS = 16;
// A rule page shows a hookah under the first and above the second price whenever the catalog has one.
export const PRICE_SPREAD = [1500, 6000];

export const THIN_STOCK = JSON.parse(
  readFileSync(new URL("../fixtures/thin-stock-hookahs.json", import.meta.url))
).map(({ name, pattern }) => [name, new RegExp(pattern, "iu")]);

const card = (odId) => ({ attributes: { odId } });
const odIds = (products) => products.map(({ attributes }) => attributes.odId);

// The fill-up query without the listed products left out, so a new pick list needs no new recording.
export const fillCandidateFilters = (landing) => {
  const { fill, fillSort } = landing.selection;
  if (!fill?.length) return null;
  const { fill: filters, sort } = selectionFilters(
    { products: [], fill, fillSort },
    landingListFilters(landing),
    LANDING_SECTIONS[landing.section].excludedBrands ?? []
  );
  return { filters, sort };
};

export const fillRule = ({ selection: { fill, fillSort } }) =>
  JSON.parse(
    JSON.stringify({ fill: fill ?? null, fillSort: fillSort ?? null })
  );

// The variables of the candidates read a rule page makes; one recording serves every city sharing them.
export const ruleVariables = (landing) =>
  landing.selection?.rule
    ? landingCandidatesVariables(landingSelectionFilters(landing).candidates)
    : null;

export const ruleRecording = (landing) =>
  JSON.parse(
    JSON.stringify({
      rule: landing.selection.rule,
      variables: ruleVariables(landing)
    })
  );

export const ruleGroups = (landing, recorded) =>
  ruleSelection(
    landing.selection.rule,
    recorded?.primary ?? [],
    recorded?.secondary ?? []
  );

const pickable = (landing, catalog, locale, minUnits) => {
  const excluded = LANDING_SECTIONS[landing.section].excludedBrands ?? [];
  return landing.selection.products
    .map(({ id }) => id)
    .filter((id) => {
      const product = catalog[id];
      return (
        product &&
        (product.units[locale] ?? 0) >= minUnits &&
        !excluded.includes(product.brand)
      );
    });
};

// `sold` leaves out picks with fewer units than a fill-up needs, as if they sold.
export const resolveSelection = (
  landing,
  { catalog, candidates, rule },
  locale,
  { sold = false } = {}
) => {
  if (landing.selection.rule) {
    const { assembled, shafts } = ruleGroups(landing, rule);
    return [...assembled, ...shafts];
  }
  const ids = landing.selection.products.map(({ id }) => id);
  const picked = pickable(landing, catalog, locale, sold ? FILL_MIN_UNITS : 1);
  const fill = (candidates?.[locale] ?? []).filter((id) => !ids.includes(id));
  return odIds(orderSelection(ids, picked.map(card), fill.map(card)));
};

const sameSet = (a, b) =>
  a.length === b.length && a.every((id) => b.includes(id));

const ruleProblems = (landing, { rule, parentFirstPage }) => {
  const problems = [];
  const warnings = [];
  const label = `${landing.section} ${landing.slug}`;
  const excluded = LANDING_SECTIONS[landing.section].excludedBrands ?? [];
  const shown = resolveSelection(landing, { rule }, "uk");
  const rows = new Map(
    (rule?.primary ?? []).map((row) => [row.attributes.odId, row])
  );
  for (const id of shown) {
    const { name, brand } = rows.get(id).attributes;
    const slug = brand?.data?.attributes?.slug;
    if (excluded.includes(slug))
      problems.push(`${label}: ${id} ${name} is of the excluded brand ${slug}`);
    for (const [line, pattern] of THIN_STOCK) {
      if (pattern.test(name))
        problems.push(
          `${label}: ${id} ${name} is of the thin-stock line ${line}`
        );
    }
  }
  if (shown.length < MIN_SELECTION_SIZE)
    problems.push(`${label}: shows ${shown.length} cards`);
  else if (shown.length < RULE_CARDS)
    warnings.push(`${label}: shows ${shown.length} cards`);
  const inBoth = new Set(rule?.secondary ?? []);
  const prices = (ids) => ids.map((id) => shownPrice(rows.get(id)));
  const offered = prices([...rows.keys()].filter((id) => inBoth.has(id)));
  const [low, high] = PRICE_SPREAD;
  const { assembled } = ruleGroups(landing, rule);
  if (
    offered.some((price) => price < low) &&
    !prices(shown).some((price) => price < low)
  )
    problems.push(`${label}: shows nothing under ${low} грн`);
  if (
    offered.some((price) => price > high) &&
    !prices(assembled).some((price) => price > high)
  )
    problems.push(`${label}: shows no whole hookah above ${high} грн`);
  for (const locale of LOCALES) {
    if (sameSet(shown, parentFirstPage[locale] ?? []))
      problems.push(`${label} ${locale}: shows the parent's first page`);
  }
  return { problems, warnings };
};

// When the parent's first page already shows every product of the section, a city page cannot open with others.
export const parentShowsWholeSection = (catalog, parent = []) => {
  const ids = Object.keys(catalog).map(Number);
  return ids.length > 0 && ids.every((id) => parent.includes(id));
};

// Problems with one city page; `warnings` do not fail a check.
export const selectionProblems = (landing, recorded) => {
  if (landing.selection.rule) return ruleProblems(landing, recorded);
  const { catalog, candidates, parentFirstPage } = recorded;
  const problems = [];
  const warnings = [];
  const label = `${landing.section} ${landing.slug}`;
  const excluded = LANDING_SECTIONS[landing.section].excludedBrands ?? [];
  for (const { id, name } of landing.selection.products) {
    const product = catalog[id];
    for (const locale of LOCALES) {
      if (!product || product.units[locale] === undefined) {
        problems.push(`${label}: pick ${id} ${name} is missing in ${locale}`);
      } else if (!(product.units[locale] > 0)) {
        problems.push(`${label}: pick ${id} ${name} is sold out in ${locale}`);
      }
    }
    if (!product) continue;
    if (excluded.includes(product.brand)) {
      problems.push(
        `${label}: pick ${id} ${name} is of the excluded brand ${product.brand}`
      );
    }
  }
  for (const locale of LOCALES) {
    const recordedParent = parentFirstPage?.[locale] ?? [];
    const parent = parentShowsWholeSection(catalog, recordedParent)
      ? []
      : recordedParent;
    const shown = resolveSelection(landing, { catalog, candidates }, locale);
    const sold = resolveSelection(landing, { catalog, candidates }, locale, {
      sold: true
    });
    const early = shown
      .slice(0, FIRST_ROWS)
      .filter((id) => parent.includes(id));
    if (early.length) {
      problems.push(
        `${label} ${locale}: cards ${early.map((id) => `${id} (#${shown.indexOf(id) + 1})`).join(", ")} are on the parent's first page`
      );
    }
    if (shown.length < MIN_SELECTION_SIZE) {
      problems.push(`${label} ${locale}: shows ${shown.length} cards`);
    }
    if (sold.length < MIN_SELECTION_SIZE) {
      problems.push(
        `${label} ${locale}: would show ${sold.length} cards once its single-unit picks sell`
      );
    }
    const later = sold.slice(0, FIRST_ROWS).filter((id) => parent.includes(id));
    if (later.length) {
      warnings.push(
        `${label} ${locale}: once its single-unit picks sell, cards ${later.map((id) => `${id} (#${sold.indexOf(id) + 1})`).join(", ")} would be on the parent's first page`
      );
    }
  }
  return { problems, warnings };
};
