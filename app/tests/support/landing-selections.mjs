// Resolves city selections against a recorded or live catalog the way the storefront query does.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createLoader, src } from "./load-tsx.mjs";

const load = createLoader({});
const { LANDING_SECTIONS, landingListFilters } = load(
  resolve(src, "utils/catalog/catalogLandings.ts")
);
const { FILL_MIN_UNITS, MIN_SELECTION_SIZE, orderSelection, selectionFilters } =
  load(resolve(src, "utils/catalog/landingSelections.ts"));

export const LOCALES = ["uk", "ru"];
export const FIRST_ROWS = 8;
export const FILL_CANDIDATES = 48;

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
  { catalog, candidates },
  locale,
  { sold = false } = {}
) => {
  const ids = landing.selection.products.map(({ id }) => id);
  const picked = pickable(landing, catalog, locale, sold ? FILL_MIN_UNITS : 1);
  const fill = (candidates?.[locale] ?? []).filter((id) => !ids.includes(id));
  return odIds(orderSelection(ids, picked.map(card), fill.map(card)));
};

// Problems with one city page; `warnings` do not fail a check.
export const selectionProblems = (
  landing,
  { catalog, candidates, parentFirstPage }
) => {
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
    if (landing.section === "hookah") {
      for (const [line, pattern] of THIN_STOCK) {
        if (pattern.test(product.name)) {
          problems.push(
            `${label}: pick ${id} ${name} is of the thin-stock line ${line}`
          );
        }
      }
    }
  }
  for (const locale of LOCALES) {
    const parent = parentFirstPage[locale] ?? [];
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
