"use strict";

const TOBACCO_COMPONENT = "products.tobacco";

const WEIGHT_UNIT = "(?:\\u0433\\u0440\\u0430\\u043c\\p{L}*|\\u0433\\u0440|\\u0433|grams?|gr|g)";
const weightPattern = () =>
  new RegExp(`(?<![\\p{L}\\p{N}])(\\d+(?:[.,]\\d+)?)\\s*${WEIGHT_UNIT}\\.?(?!\\p{L})`, "giu");

const versionKey = (locale, published) => `${locale}/${published ? "published" : "draft"}`;
const isNil = (value) => value === null || value === undefined;
const unique = (values) => [...new Set(values)];

const weightsInName = (name) =>
  unique([...String(name ?? "").matchAll(weightPattern())].map((match) => Number(match[1].replace(",", "."))));

const latinTokens = (text) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
const anyTokens = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const cyrillicTokens = (text) => text.toLowerCase().match(/[\p{Script=Cyrillic}\p{N}]+/gu) ?? [];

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

const plainText = (value) =>
  String(value ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/['’`]/g, "")
    .replace(weightPattern(), " ");

const flavourKey = (name, brandName = "") => {
  const text = plainText(name);
  const brand = plainText(brandName);
  const latin = latinTokens(text);
  if (latin.length > 0) {
    return withoutSequence(latin, latinTokens(brand)).join(" ");
  }
  return withoutSequence(anyTokens(text), anyTokens(brand)).join(" ");
};

const cyrillicPart = (name) => cyrillicTokens(plainText(name).replace(/[a-z0-9]+/gi, " ")).join(" ");

const isGenericKey = (key, brandName = "") => {
  const brand = plainText(brandName);
  return key === "" || /^[\d\s]+$/.test(key) || key === latinTokens(brand).join(" ") || key === anyTokens(brand).join(" ");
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
  isNil(value) ||
  value === "" ||
  (Array.isArray(value) && value.length === 0) ||
  (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);

const rowProblems = (row) => {
  const problems = [];
  if (!row.locale) {
    problems.push("row has no locale");
  }
  const components = row.components ?? [];
  if (components.length !== 1) {
    problems.push(`dynamic zone has ${components.length} components`);
  } else if (components[0].type !== TOBACCO_COMPONENT) {
    problems.push(`component is ${components[0].type}`);
  }
  const links = row.tobaccoLinks ?? [];
  if (components.length === 1 && components[0].type === TOBACCO_COMPONENT && links.length !== 1) {
    problems.push(`${links.length} tobacco links`);
  }
  if (row.tobacco && (row.tobacco.locale !== row.locale || row.tobacco.published !== row.published)) {
    problems.push(`links the ${versionKey(row.tobacco.locale, row.tobacco.published)} tobacco row`);
  }
  const weights = row.weightLinks ?? [];
  if (weights.length > 1) {
    problems.push(`${weights.length} weight links`);
  } else if (weights.length === 1 && weights[0].published !== row.published) {
    problems.push(`links the ${weights[0].published ? "published" : "draft"} weight row`);
  }
  return problems;
};

const groupBy = (items, keyOf) => {
  const map = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!map.has(key)) {
      map.set(key, []);
    }
    map.get(key).push(item);
  }
  return map;
};

const tobaccoUsers = (links) => {
  const users = new Map();
  for (const { tobaccoDocumentId, productDocumentId } of links) {
    if (!users.has(tobaccoDocumentId)) {
      users.set(tobaccoDocumentId, new Set());
    }
    users.get(tobaccoDocumentId).add(productDocumentId);
  }
  return users;
};

const decideRow = (row, tobaccoWeights, weightVersions) => {
  const named = weightsInName(row.name);
  if (named.length > 1) {
    return { action: "report", reason: `name has several weights (${named.join("/")})` };
  }
  const [existing] = row.weightLinks ?? [];
  if (existing) {
    if (named.length === 1 && named[0] !== existing.size) {
      return { action: "report", reason: `name says ${named[0]} g, product has ${existing.size} g` };
    }
    return { action: "keep", size: existing.size };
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
  const status = row.published ? "published" : "draft";
  const version = (weightVersions.get(weight.documentId) ?? {})[status];
  if (!version) {
    return { action: "report", reason: `weight ${weight.size} has no ${status} version` };
  }
  if (version.size !== weight.size) {
    return { action: "report", reason: `the ${status} version of weight ${weight.documentId} is ${version.size} g, the tobacco links ${weight.size} g` };
  }
  if (named.length === 1 && named[0] !== version.size) {
    return { action: "report", reason: `name says ${named[0]} g, tobacco says ${version.size} g` };
  }
  return { action: "set", weightId: version.id, size: version.size };
};

// A document is filled completely with one weight or reported as a whole.
const decideBackfill = ({ rows, tobaccoWeights, weightVersions, users }) => {
  const documents = [];
  for (const [documentId, docRows] of groupBy(rows, (row) => row.documentId)) {
    const reasons = [];
    const decided = docRows.map((row) => {
      const label = versionKey(row.locale, row.published);
      const problems = rowProblems(row);
      if (problems.length > 0) {
        reasons.push(`${label}: ${problems.join(", ")}`);
        return { row, decision: { action: "report" } };
      }
      const decision = decideRow(row, tobaccoWeights.get(row.tobacco.rowId), weightVersions);
      if (decision.action === "report") {
        reasons.push(`${label}: ${decision.reason}`);
      }
      return { row, decision };
    });
    const sizes = unique(decided.map(({ decision }) => decision.size).filter((size) => !isNil(size)));
    if (sizes.length > 1) {
      reasons.push(`rows would have different weights (${sizes.sort((a, b) => a - b).join(", ")} g)`);
    }
    const sets = decided.filter(({ decision }) => decision.action === "set");
    if (sets.length > 0) {
      for (const tobacco of unique(docRows.map((row) => row.tobacco?.documentId).filter(Boolean))) {
        const others = [...(users.get(tobacco) ?? [])].filter((id) => id !== documentId);
        if (others.length > 0) {
          reasons.push(`tobacco ${tobacco} is also used by ${others.sort().join(", ")}`);
        }
      }
    }
    documents.push({
      documentId,
      odId: docRows[0].odId,
      name: (docRows.find((row) => row.locale === "uk") ?? docRows[0]).name,
      rows: docRows.length,
      kept: decided.filter(({ decision }) => decision.action === "keep").length,
      reasons,
      sets: reasons.length > 0 ? [] : sets.map(({ row, decision }) => ({ row, ...decision })),
    });
  }
  return documents;
};

const TOBACCO_FIELDS = {
  tasteChart: (tobacco) => stableJson(parseJson(tobacco.tasteChart)),
  tastes: (tobacco) => [...new Set(tobacco.tastes ?? [])].sort().join(", ") || "-",
  strength: (tobacco) => tobacco.strength ?? "-",
};

const tobaccoDifferences = (tobaccos) =>
  Object.entries(TOBACCO_FIELDS)
    .map(([field, read]) => ({
      field,
      values: [...tobaccos.entries()].map(([id, tobacco]) => ({ id, value: read(tobacco) })),
    }))
    .filter(({ values }) => new Set(values.map(({ value }) => value)).size > 1);

const formatDifferences = (differences) =>
  differences
    .map(({ field, values }) => `${field}: ${values.map(({ id, value }) => `${id}=${value}`).join(" | ")}`)
    .join("; ");

const tobaccoScore = (tobacco) => (isBlank(parseJson(tobacco.tasteChart)) ? 0 : 1) + new Set(tobacco.tastes ?? []).size;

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

const groupWarnings = (group, users) => {
  const warnings = [];
  const { products } = group;
  const weights = products.map((product) => product.weight).filter((weight) => !isNil(weight));
  if (weights.length < products.length) {
    warnings.push("weight missing");
  }
  if (new Set(weights).size < weights.length) {
    warnings.push("same weight twice");
  }
  if (group.differences.length > 0) {
    warnings.push(`taste data differs (${group.differences.map(({ field }) => field).join(", ")})`);
  }
  if (new Set(products.map((product) => cyrillicPart(product.name))).size > 1) {
    warnings.push(`names differ: ${products.map((product) => `"${product.name}"`).join(" | ")}`);
  }
  for (const product of products) {
    if (new Set(Object.values(product.snapshot)).size > 1) {
      warnings.push(`${product.documentId}: versions point at different tobaccos`);
    }
    if (product.modified.length > 0) {
      warnings.push(`${product.documentId}: unpublished changes in ${product.modified.join(", ")}`);
    }
  }
  const members = new Set(products.map((product) => product.documentId));
  const tobaccos = new Set(products.flatMap((product) => Object.values(product.snapshot)).filter(Boolean));
  for (const tobacco of [...tobaccos].sort()) {
    const others = [...(users.get(tobacco) ?? [])].filter((id) => !members.has(id)).sort();
    if (others.length > 0) {
      warnings.push(`tobacco ${tobacco} is also used by ${others.join(", ")}, not in this group`);
    }
  }
  if (tobaccos.size === 1) {
    warnings.push("already one tobacco entry");
  }
  return warnings;
};

const findPairGroups = (products, users = new Map()) => {
  const groups = new Map();
  const excluded = [];
  for (const product of products) {
    if ((product.problems ?? []).length > 0) {
      continue;
    }
    if (!product.brandDocumentId) {
      excluded.push({ ...product, problems: ["no brand, not matched"] });
      continue;
    }
    const key = flavourKey(product.name, product.brandName);
    if (isGenericKey(key, product.brandName)) {
      excluded.push({ ...product, problems: [`generic name key "${key}", not matched`] });
      continue;
    }
    const id = `${product.brandDocumentId}\u0000${key}`;
    if (!groups.has(id)) {
      groups.set(id, { brand: product.brandName ?? "", flavourKey: key, products: [] });
    }
    groups.get(id).products.push(product);
  }
  const found = [...groups.values()]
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
      const result = { ...group, products, differences: tobaccoDifferences(tobaccos), survivor: suggestSurvivor(products) };
      return { ...result, warnings: groupWarnings(result, users) };
    })
    .sort((a, b) => a.brand.localeCompare(b.brand) || a.flavourKey.localeCompare(b.flavourKey));
  return { groups: found, excluded };
};

const describeMembers = (members) =>
  [...groupBy(members, (row) => row.documentId).entries()]
    .map(
      ([documentId, docRows]) =>
        `${docRows[0].odId} ${documentId} key=${unique(docRows.map((row) => row.productOdId)).join("/")} tobacco=${unique(
          docRows.map((row) => row.tobacco.documentId)
        ).join("/")}`
    )
    .sort();

// Per locale: one key over several tobacco entries, or one tobacco entry under several keys.
const staleGroupKeys = (rows) => {
  const stale = [];
  const linked = rows.filter((row) => row.tobacco);
  for (const [id, members] of groupBy(
    linked.filter((row) => !isNil(row.productOdId)),
    (row) => `${row.locale}\u0000${row.productOdId}`
  )) {
    if (new Set(members.map((row) => row.tobacco.documentId)).size > 1) {
      const [locale, key] = id.split("\u0000");
      stale.push({ kind: "key spans several tobaccos", locale, key, members: describeMembers(members) });
    }
  }
  for (const [id, members] of groupBy(linked, (row) => `${row.locale}\u0000${row.tobacco.documentId}`)) {
    if (new Set(members.map((row) => row.productOdId ?? null)).size > 1) {
      const [locale, tobacco] = id.split("\u0000");
      stale.push({ kind: "tobacco under several keys", locale, tobacco, members: describeMembers(members) });
    }
  }
  return stale;
};

const snapshotOf = (rows) =>
  Object.fromEntries(
    [...rows]
      .sort((a, b) => versionKey(a.locale, a.published).localeCompare(versionKey(b.locale, b.published)))
      .map((row) => [versionKey(row.locale, row.published), row.tobacco?.documentId ?? null])
  );

const modifiedLocales = (rows) =>
  [...groupBy(rows, (row) => row.locale).entries()]
    .filter(([, versions]) => {
      const draft = versions.find((row) => !row.published);
      const published = versions.find((row) => row.published);
      return draft && published && new Date(draft.updatedAt).getTime() > new Date(published.updatedAt).getTime();
    })
    .map(([locale]) => locale)
    .sort();

const PAIR_COLUMNS = [
  ["group", (group, product, index) => index + 1],
  ["brand", (group) => group.brand],
  ["flavour_key", (group) => group.flavourKey],
  ["suggested_survivor", (group) => group.survivor ?? ""],
  ["product_document_id", (group, product) => product.documentId],
  ["od_id", (group, product) => product.odId],
  ["name", (group, product) => product.name],
  ["status", (group, product) => product.status],
  ["weight", (group, product) => product.weight ?? ""],
  ["weight_source", (group, product) => product.weightSource ?? ""],
  ["tobacco_document_id", (group, product) => product.tobaccoDocumentId ?? ""],
  ["tobacco_name", (group, product) => product.tobacco?.name ?? ""],
  ["draft_modified", (group, product) => product.modified.join(" ") || "no"],
  ["tobacco_differences", (group) => formatDifferences(group.differences)],
  ["warnings", (group) => group.warnings.join("; ")],
];
const STALE_COLUMNS = [
  ["kind", (entry) => entry.kind],
  ["locale", (entry) => entry.locale],
  ["key_or_tobacco", (entry) => entry.key ?? entry.tobacco],
  ["members", (entry) => entry.members.join("; ")],
];
const SKIPPED_COLUMNS = [
  ["od_id", (entry) => entry.odId],
  ["product_document_id", (entry) => entry.documentId],
  ["name", (entry) => entry.name],
  ["problems", (entry) => entry.problems.join("; ")],
];

const csvCell = (value) => (/[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
const markdownCell = (value) => value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

const table = (columns, rows, format) => {
  const header = columns.map(([name]) => name);
  const cells = rows.map((row) => columns.map(([, read]) => String(read(...row) ?? "")));
  if (format === "md") {
    return [
      `| ${header.join(" | ")} |`,
      `| ${header.map(() => "---").join(" | ")} |`,
      ...cells.map((row) => `| ${row.map(markdownCell).join(" | ")} |`),
    ].join("\n");
  }
  return [header, ...cells].map((row) => row.map(csvCell).join(",")).join("\n");
};

const formatReport = ({ groups, stale, skipped }, format) => {
  const pairs = table(
    PAIR_COLUMNS,
    groups.flatMap((group, index) => group.products.map((product) => [group, product, index])),
    format
  );
  const staleTable = table(STALE_COLUMNS, stale.map((entry) => [entry]), format);
  const skippedTable = table(SKIPPED_COLUMNS, skipped.map((entry) => [entry]), format);
  if (format === "md") {
    return `## Weight pairs\n\n${pairs}\n\n## Stale group keys\n\n${staleTable}\n\n## Skipped products\n\n${skippedTable}\n`;
  }
  return { pairs: `${pairs}\n`, stale: `${staleTable}\n`, skipped: `${skippedTable}\n` };
};

class UsageError extends Error {}

const parseArgs = (argv, spec, { positional = 0 } = {}) => {
  const args = { positional: [] };
  for (const [name, type] of Object.entries(spec)) {
    args[name] = type === "boolean" ? false : undefined;
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      if (args.positional.length >= positional) {
        throw new UsageError(`unexpected argument: ${arg}`);
      }
      args.positional.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (!Object.hasOwn(spec, name)) {
      throw new UsageError(`unknown flag: --${name}`);
    }
    if (spec[name] === "boolean") {
      if (inline !== undefined) {
        throw new UsageError(`--${name} takes no value`);
      }
      args[name] = true;
      continue;
    }
    const value = inline ?? argv[(index += 1)];
    if (value === undefined || value === "" || value.startsWith("--")) {
      throw new UsageError(`--${name} needs a value`);
    }
    args[name] = value;
  }
  return args;
};

const SECRET_KEYS = [
  "DATABASE_URL",
  "DATABASE_HOST",
  "DATABASE_NAME",
  "DATABASE_USERNAME",
  "DATABASE_PASSWORD",
  "PGHOST",
  "PGDATABASE",
  "PGUSER",
  "PGPASSWORD",
];

const safeErrorMessage = (error, env = process.env) => {
  let text = `${error?.code ? `${error.code}: ` : ""}${error?.message ?? String(error)}`;
  const secrets = new Set(SECRET_KEYS.map((key) => env[key]).filter(Boolean));
  if (env.DATABASE_SCHEMA && env.DATABASE_SCHEMA !== "public") {
    secrets.add(env.DATABASE_SCHEMA);
  }
  if (env.DATABASE_URL && URL.canParse(env.DATABASE_URL)) {
    const url = new URL(env.DATABASE_URL);
    for (const part of [url.hostname, url.username, url.password, url.host, url.pathname.slice(1)]) {
      if (part) secrets.add(decodeURIComponent(part));
    }
  }
  for (const secret of [...secrets].filter((value) => value.length >= 3).sort((a, b) => b.length - a.length)) {
    text = text.split(secret).join("<redacted>");
  }
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<redacted-url>")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "<redacted-host>");
};

module.exports = {
  TOBACCO_COMPONENT,
  UsageError,
  versionKey,
  weightsInName,
  flavourKey,
  cyrillicPart,
  isGenericKey,
  rowProblems,
  tobaccoUsers,
  decideBackfill,
  tobaccoDifferences,
  formatDifferences,
  findPairGroups,
  staleGroupKeys,
  snapshotOf,
  modifiedLocales,
  formatReport,
  parseArgs,
  safeErrorMessage,
};
