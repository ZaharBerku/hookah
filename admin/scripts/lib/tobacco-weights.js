"use strict";

const { mostCommonKey } = require("../../src/api/product/utils/group-key");

const WEIGHT_IN_NAME = /(?<![\p{L}\p{N}])\d+(?:[.,]\d+)?\s*(?:грам\p{L}*|гр|г|grams?|gr|g)\.?(?!\p{L})/giu;

const latinTokens = (text) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
const anyTokens = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

const withoutSequence = (tokens, sequence) => {
  if (sequence.length === 0 || sequence.length >= tokens.length) {
    return tokens;
  }
  for (let start = 0; start + sequence.length <= tokens.length; start += 1) {
    if (sequence.every((token, offset) => tokens[start + offset] === token)) {
      return [...tokens.slice(0, start), ...tokens.slice(start + sequence.length)];
    }
  }
  return tokens;
};

/**
 * The flavour part of a product name: the Latin words without the brand, the
 * translation in brackets and the weight. Names without Latin words keep all their words.
 */
const flavourKey = (name, brandName = "") => {
  const text = String(name ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/['’`]/g, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(WEIGHT_IN_NAME, " ");
  const latin = latinTokens(text);
  if (latin.length > 0) {
    return withoutSequence(latin, latinTokens(String(brandName ?? ""))).join(" ");
  }
  return withoutSequence(anyTokens(text), anyTokens(String(brandName ?? ""))).join(" ");
};

const stableJson = (value) => {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
};

const parseJson = (value) => {
  if (typeof value !== "string") {
    return value ?? null;
  }
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

const isBlank = (value) =>
  value === null ||
  value === undefined ||
  value === "" ||
  (Array.isArray(value) && value.length === 0) ||
  (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);

const TOBACCO_FIELDS = {
  tasteChart: (tobacco) => stableJson(parseJson(tobacco.tasteChart)),
  tastes: (tobacco) => [...new Set(tobacco.tastes ?? [])].sort().join(","),
  strength: (tobacco) => tobacco.strength ?? "",
};

/** Fields of the tobacco entries that are not the same across the given entries. */
const tobaccoDifferences = (tobaccos) =>
  Object.entries(TOBACCO_FIELDS)
    .filter(([, read]) => new Set(tobaccos.map(read)).size > 1)
    .map(([field]) => field);

const tobaccoScore = (tobacco) =>
  (isBlank(parseJson(tobacco.tasteChart)) ? 0 : 1) + new Set(tobacco.tastes ?? []).size;

/** The tobacco entry with the most taste data; ties go to the entry of the oldest product. */
const suggestSurvivor = (products) => {
  const candidates = new Map();
  for (const product of products) {
    if (!product.tobaccoDocumentId) {
      continue;
    }
    const known = candidates.get(product.tobaccoDocumentId);
    const odId = Number(product.odId) || Number.MAX_SAFE_INTEGER;
    if (!known || odId < known.odId) {
      candidates.set(product.tobaccoDocumentId, { odId, score: tobaccoScore(product.tobacco ?? {}) });
    }
  }
  const [best] = [...candidates.entries()].sort(([, a], [, b]) => b.score - a.score || a.odId - b.odId);
  return best?.[0] ?? null;
};

const groupNotes = (products) => {
  const notes = [];
  const weights = products.map((product) => product.weight).filter((weight) => weight !== null && weight !== undefined);
  if (weights.length < products.length) {
    notes.push("weight missing");
  }
  if (new Set(weights).size < weights.length) {
    notes.push("same weight twice");
  }
  if (products.some((product) => !product.tobaccoDocumentId)) {
    notes.push("tobacco missing");
  }
  if (new Set(products.map((product) => product.tobaccoDocumentId)).size === 1) {
    notes.push("already one tobacco entry");
  }
  return notes;
};

/**
 * Groups products of one brand whose names have the same flavour key.
 * Only groups of two or more products are returned, sorted by brand and key.
 */
const findPairGroups = (products) => {
  const groups = new Map();
  for (const product of products) {
    const key = flavourKey(product.name, product.brandName);
    if (!key) {
      continue;
    }
    const brandKey = product.brandDocumentId ?? `name:${String(product.brandName ?? "").toLowerCase()}`;
    const id = `${brandKey}\u0000${key}`;
    if (!groups.has(id)) {
      groups.set(id, { brand: product.brandName ?? "", flavourKey: key, products: [] });
    }
    groups.get(id).products.push(product);
  }
  return [...groups.values()]
    .filter((group) => group.products.length > 1)
    .map((group) => {
      const products = [...group.products].sort(
        (a, b) => (a.weight ?? Infinity) - (b.weight ?? Infinity) || Number(a.odId) - Number(b.odId)
      );
      const tobaccos = new Map();
      for (const product of products) {
        if (product.tobaccoDocumentId) {
          tobaccos.set(product.tobaccoDocumentId, product.tobacco ?? {});
        }
      }
      return {
        ...group,
        products,
        differences: tobaccoDifferences([...tobaccos.values()]),
        notes: groupNotes(products),
        survivor: suggestSurvivor(products),
      };
    })
    .sort((a, b) => a.brand.localeCompare(b.brand) || a.flavourKey.localeCompare(b.flavourKey));
};

const REPORT_COLUMNS = [
  ["group", (group, product, index) => index + 1],
  ["brand", (group) => group.brand],
  ["flavour_key", (group) => group.flavourKey],
  ["od_id", (group, product) => product.odId],
  ["product_document_id", (group, product) => product.documentId],
  ["name", (group, product) => product.name],
  ["status", (group, product) => product.status],
  ["weight", (group, product) => product.weight ?? ""],
  ["weight_source", (group, product) => product.weightSource ?? ""],
  ["tobacco_document_id", (group, product) => product.tobaccoDocumentId ?? ""],
  ["tobacco_name", (group, product) => product.tobacco?.name ?? ""],
  ["suggested_survivor", (group, product) => (product.tobaccoDocumentId === group.survivor ? "yes" : "")],
  ["tobacco_differences", (group) => group.differences.join(", ")],
  ["notes", (group) => group.notes.join(", ")],
];

const reportRows = (groups) =>
  groups.flatMap((group, index) =>
    group.products.map((product) => REPORT_COLUMNS.map(([, read]) => String(read(group, product, index) ?? "")))
  );

const csvCell = (value) => (/[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
const markdownCell = (value) => value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

const formatReport = (groups, format) => {
  const header = REPORT_COLUMNS.map(([name]) => name);
  const rows = reportRows(groups);
  if (format === "md") {
    return [
      `| ${header.join(" | ")} |`,
      `| ${header.map(() => "---").join(" | ")} |`,
      ...rows.map((row) => `| ${row.map(markdownCell).join(" | ")} |`),
      "",
    ].join("\n");
  }
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
};

/** A merge list for the owner to review: one entry per group that still spans several tobacco entries. */
const mergeTemplate = (groups) =>
  groups
    .filter((group) => group.survivor && new Set(group.products.map((p) => p.tobaccoDocumentId)).size > 1)
    .map((group) => ({
      label: `${group.brand} / ${group.flavourKey}`,
      survivor: group.survivor,
      products: group.products.map((product) => product.documentId),
    }));

/**
 * What the backfill does with one product row: `set` the weight row of the same
 * status as the product row, `skip` a row that has a weight, or `report` why it cannot.
 */
const decideBackfill = ({ hasWeight, tobaccoRowId, tobaccoWeights, published, weightVersions }) => {
  if (hasWeight) {
    return { action: "skip", reason: "has weight" };
  }
  if (!tobaccoRowId) {
    return { action: "report", reason: "no tobacco" };
  }
  const documents = [...new Map((tobaccoWeights ?? []).map((weight) => [weight.documentId, weight])).values()];
  if (documents.length === 0) {
    return { action: "report", reason: "tobacco has no weight" };
  }
  if (documents.length > 1) {
    const sizes = documents.map((weight) => weight.size).sort((a, b) => a - b);
    return { action: "report", reason: `tobacco has ${documents.length} weights (${sizes.join(", ")})` };
  }
  const [weight] = documents;
  const versions = weightVersions.get(weight.documentId) ?? {};
  const weightId = published ? versions.published : versions.draft;
  if (!weightId) {
    return {
      action: "report",
      reason: `weight ${weight.size} has no ${published ? "published" : "draft"} version`,
    };
  }
  return { action: "set", weightId, size: weight.size };
};

const validateMergeList = (list) => {
  const errors = [];
  if (!Array.isArray(list)) {
    return ["the merge list must be a JSON array of { survivor, products }"];
  }
  const seenProducts = new Map();
  const seenSurvivors = new Map();
  list.forEach((group, index) => {
    const at = `group ${index + 1}${group?.label ? ` (${group.label})` : ""}`;
    if (!group || typeof group.survivor !== "string" || group.survivor.trim() === "") {
      errors.push(`${at}: survivor must be a tobacco documentId`);
    } else if (seenSurvivors.has(group.survivor)) {
      errors.push(`${at}: survivor ${group.survivor} is also used by group ${seenSurvivors.get(group.survivor)}`);
    } else {
      seenSurvivors.set(group.survivor, index + 1);
    }
    if (!Array.isArray(group?.products) || group.products.length === 0) {
      errors.push(`${at}: products must be a non-empty array of product documentIds`);
      return;
    }
    for (const product of group.products) {
      if (typeof product !== "string" || product.trim() === "") {
        errors.push(`${at}: every product must be a documentId string`);
      } else if (seenProducts.has(product)) {
        errors.push(`${at}: product ${product} is also listed in group ${seenProducts.get(product)}`);
      } else {
        seenProducts.set(product, index + 1);
      }
    }
  });
  return errors;
};

const versionKey = (locale, published) => `${locale}|${published ? "published" : "draft"}`;

/**
 * Plans one merge from a snapshot of the database: which component links move to
 * which survivor row, the group key per locale and the tobacco entries to unpublish.
 */
const planMerge = ({ group, productRows, survivorRows, siblingRows, oldTobaccoRows, outsideLinks }) => {
  const errors = [];
  const warnings = [];
  const listed = new Set(group.products);
  const found = new Set(productRows.map((row) => row.documentId));
  for (const documentId of listed) {
    if (!found.has(documentId)) {
      errors.push(`product ${documentId} not found`);
    }
  }
  if (survivorRows.length === 0) {
    errors.push(`survivor tobacco ${group.survivor} not found`);
  }
  const survivorByVersion = new Map(survivorRows.map((row) => [versionKey(row.locale, row.published), row.id]));

  const relinks = [];
  for (const row of productRows) {
    const label = `product ${row.documentId} (odId ${row.odId}, ${versionKey(row.locale, row.published)})`;
    if (!row.cmpId) {
      errors.push(`${label} has no tobacco component`);
      continue;
    }
    if (!row.weightId) {
      errors.push(`${label} has no weight; run the weight backfill first`);
    }
    const locale = row.tobaccoLocale ?? row.locale;
    const published = row.tobaccoRowId ? row.tobaccoPublished : row.published;
    const to = survivorByVersion.get(versionKey(locale, published));
    if (!to) {
      errors.push(`survivor ${group.survivor} has no ${versionKey(locale, published)} version for ${label}`);
      continue;
    }
    if (to !== row.tobaccoRowId) {
      relinks.push({ cmpId: row.cmpId, linkId: row.linkId ?? null, from: row.tobaccoRowId ?? null, to });
    }
  }

  const weightsByProduct = new Map();
  for (const row of productRows) {
    if (row.weightDocumentId) {
      weightsByProduct.set(row.documentId, row.weightDocumentId);
    }
  }
  const weightOwners = new Map();
  for (const [documentId, weight] of weightsByProduct) {
    if (weightOwners.has(weight)) {
      warnings.push(`products ${weightOwners.get(weight)} and ${documentId} have the same weight`);
    } else {
      weightOwners.set(weight, documentId);
    }
  }

  const keys = [];
  const members = [...productRows, ...siblingRows.filter((row) => !listed.has(row.documentId))];
  for (const locale of [...new Set(members.map((row) => row.locale))].sort()) {
    const inLocale = members.filter((row) => row.locale === locale);
    const keysOf = new Map();
    for (const row of inLocale) {
      const known = keysOf.get(row.documentId) ?? new Set();
      known.add(row.productOdId === null || row.productOdId === undefined ? null : Number(row.productOdId));
      keysOf.set(row.documentId, known);
    }
    const key = mostCommonKey([...keysOf.values()].flatMap((known) => [...known]));
    if (key === null) {
      warnings.push(`no product of the group has a group key in locale ${locale}; keys stay empty`);
      continue;
    }
    const changes = [...keysOf.entries()]
      .filter(([, known]) => known.size !== 1 || !known.has(key))
      .map(([documentId, known]) => ({ documentId, before: [...known] }));
    keys.push({ locale, key, documentIds: [...keysOf.keys()], changes });
  }

  const unpublish = [];
  const keep = [];
  const oldDocuments = new Set(
    productRows.map((row) => row.tobaccoDocumentId).filter((id) => id && id !== group.survivor)
  );
  for (const documentId of [...oldDocuments].sort()) {
    const rows = oldTobaccoRows.filter((row) => row.documentId === documentId);
    const links = outsideLinks.get(documentId) ?? 0;
    if (links > 0) {
      keep.push({ documentId, reason: `still used by ${links} other link(s)` });
      continue;
    }
    const publishedRows = rows.filter((row) => row.published);
    if (publishedRows.length === 0) {
      keep.push({ documentId, reason: "not published" });
      continue;
    }
    const draftLocales = new Set(rows.filter((row) => !row.published).map((row) => row.locale));
    const orphans = publishedRows.filter((row) => !draftLocales.has(row.locale)).map((row) => row.locale);
    if (orphans.length > 0) {
      keep.push({ documentId, reason: `no draft in ${orphans.join(", ")}, unpublish it in the admin` });
      continue;
    }
    unpublish.push({ documentId, rowIds: publishedRows.map((row) => row.id) });
  }

  return { errors, warnings, relinks, keys, unpublish, keep };
};

const parseArgs = (argv) => {
  const args = { apply: false, positional: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") {
      args.apply = true;
    } else if (arg.startsWith("--")) {
      const [name, inline] = arg.slice(2).split("=", 2);
      args[name] = inline ?? argv[(index += 1)];
    } else {
      args.positional.push(arg);
    }
  }
  return args;
};

module.exports = {
  flavourKey,
  tobaccoDifferences,
  suggestSurvivor,
  findPairGroups,
  formatReport,
  mergeTemplate,
  decideBackfill,
  validateMergeList,
  planMerge,
  parseArgs,
  versionKey,
};
