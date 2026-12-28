"use strict";

const { DomUtils } = require("htmlparser2");
const { optionKey } = require("../diff");
const LABELS = require("./kalyanchik-labels.json");

const OPTIONS_CLASS = "options-category";
const CHOICE_CLASS = "opt-cat";
const SWITCH_TYPES = new Set(["radio", "checkbox"]);
const PRICING_ORDER = ["card", "variant", "ambiguous"];
const INVISIBLE = /[\u200b-\u200d\u2060\ufeff]/g;
const SKU_EDGES = /^[\s\u200b-\u200d\u2060]+|[\s\u200b-\u200d\u2060]+$/g;
const NUMBER = "\\d[\\d \\u00a0\\u2009\\u202f]*(?:[.,]\\d+)?";
const SIGN = "[+\\u2212\\u2013-]";
const CURRENCY = LABELS.currency.map((mark) => mark.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
const MONEY = new RegExp(`(${SIGN}\\s*)?(?:${NUMBER}\\s*(?:${CURRENCY})|(?:${CURRENCY})\\s*${NUMBER})`, "giu");
const SIGNED_PERCENT = new RegExp(`${SIGN}\\s*${NUMBER}\\s*%`, "u");
const AMOUNT = new RegExp(`^${SIGN}?\\s*${NUMBER}$`, "u");

const headerKey = (text) => optionKey(text.replace(INVISIBLE, "")).replace(/\s*[:.]$/, "");

const COLUMN_KINDS = new Map(
  Object.values(LABELS.columns).flatMap((columns) =>
    Object.entries(columns).flatMap(([kind, names]) => names.map((name) => [headerKey(name), kind]))
  )
);

const hasClass = (node, name) => Boolean(node.attribs?.class?.split(/\s+/).includes(name));
const cleanText = (node) => DomUtils.textContent(node).replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
const closest = (node, name) => {
  let parent = node.parent;
  while (parent && parent.name !== name) parent = parent.parent;
  return parent ?? null;
};
const worst = (levels) => {
  const ranks = levels.map((level) => (PRICING_ORDER.includes(level) ? PRICING_ORDER.indexOf(level) : PRICING_ORDER.length - 1));
  return PRICING_ORDER[Math.max(0, ...ranks)];
};

const rowsOf = (table) =>
  DomUtils.findAll((node) => node.name === "tr" && closest(node, "table") === table, table.children ?? [])
    .map((row) => (row.children ?? []).filter((cell) => cell.name === "td" || cell.name === "th"))
    .filter((cells) => cells.length > 0);

const spans = (cell) => ["colspan", "rowspan"].some((name) => Number(cell.attribs?.[name] ?? 1) !== 1);

const tableColumns = (table) => {
  const [header, ...rows] = rowsOf(table);
  const kinds = (header ?? []).map((cell) => COLUMN_KINDS.get(headerKey(cleanText(cell))) ?? null);
  return kinds.some(Boolean) ? { header, kinds, rows } : null;
};

const moneyLevel = (text) => {
  const amounts = [...text.matchAll(MONEY)];
  if (amounts.some(([, sign]) => !sign)) return "ambiguous";
  return amounts.length > 0 || SIGNED_PERCENT.test(text) ? "variant" : "card";
};

const cellLevel = (kind, text) => {
  if (kind === "sku") return "card";
  if (kind === "price" || kind === "surcharge") return "variant";
  const level = moneyLevel(text);
  return kind === null && level === "card" && AMOUNT.test(text) ? "ambiguous" : level;
};

const tablePricing = ({ kinds, rows }) => {
  const levels = [];
  for (const cells of rows) {
    const aligned = cells.length === kinds.length && !cells.some(spans);
    cells.forEach((cell, index) => levels.push(cellLevel(aligned ? kinds[index] : null, cleanText(cell))));
  }
  kinds.forEach((kind, index) => {
    if (kind !== "price" && kind !== "surcharge") return;
    const amounts = rows.map((cells) => (cells[index] ? cleanText(cells[index]) : ""));
    const numeric = (text) => AMOUNT.test(text) || [...text.matchAll(MONEY)].length === 1;
    if (!amounts.every(numeric)) levels.push("ambiguous");
  });
  return worst(levels);
};

const looseText = (node, tables) => {
  if (tables.has(node)) return "";
  if (node.type === "text") return node.data;
  return (node.children ?? []).map((child) => looseText(child, tables)).join(" ");
};

const isSwitch = (node) => node.name === "select" || (node.name === "input" && SWITCH_TYPES.has((node.attribs?.type ?? "").toLowerCase()));

const rowOptionId = (cells) => {
  const values = DomUtils.findAll(isSwitch, cells).map((input) => (input.attribs?.value ?? "").trim());
  if (values.length > 1) return undefined;
  return values[0] || null;
};

const cellName = (cell) => {
  const text = cleanText(cell);
  if (text) return text;
  const titles = new Set(
    DomUtils.findAll((node) => Boolean(node.attribs), cell.children ?? [])
      .flatMap((node) => [node.attribs.title, node.attribs.alt])
      .map((value) => (value ?? "").trim())
      .filter(Boolean)
  );
  return titles.size === 1 ? [...titles][0] : "";
};

const textNodes = (node) => (node.type === "text" ? [node.data] : (node.children ?? []).flatMap(textNodes));

const skuValues = (cell) => textNodes(cell).map((text) => text.replace(SKU_EDGES, "")).filter(Boolean);

const tableRows = ({ header, kinds, rows }) => {
  const column = (kind) => kinds.flatMap((value, index) => (value === kind ? [index] : []));
  const [colors, skus] = [column("color"), column("sku")];
  if (colors.length > 1 || skus.length > 1 || header.some(spans)) return null;
  const read = [];
  for (const cells of rows) {
    if (cells.length !== kinds.length || cells.some(spans)) return null;
    const optionId = rowOptionId(cells);
    const name = colors.length === 1 ? cellName(cells[colors[0]]) : "";
    if (!name && optionId === null && cells.every((cell) => !cleanText(cell))) continue;
    if (optionId === undefined || (!name && optionId === null)) return null;
    const values = skus.length === 1 ? [...new Set(skuValues(cells[skus[0]]))] : [];
    for (const colorSku of values.length > 0 ? values : [null]) read.push({ optionId, name, colorSku });
  }
  return read;
};

const readTable = (root) => {
  const nodes = root ? [root] : [];
  const blocks = DomUtils.findAll((node) => hasClass(node, OPTIONS_CLASS), nodes);
  const tables = new Map();
  for (const table of DomUtils.findAll((node) => node.name === "table", blocks)) {
    const columns = tableColumns(table);
    if (columns) tables.set(table, columns);
  }
  const found = [...tables.values()];
  const rows = found.length === 1 ? tableRows(found[0]) : null;
  const status = found.length === 0 ? "absent" : rows ? "read" : "unreadable";
  const loose = blocks.map((block) => looseText(block, tables)).join(" ");
  return {
    status,
    rows: rows ?? [],
    pricing: worst([moneyLevel(loose), ...found.map(tablePricing)]),
    choice:
      found.some((table) => table.rows.length > 0) ||
      DomUtils.existsOne(isSwitch, blocks) ||
      DomUtils.existsOne((node) => hasClass(node, CHOICE_CLASS), nodes),
  };
};

const readVariantTable = (root) => {
  try {
    return readTable(root);
  } catch {
    return { status: "unreadable", rows: [], pricing: "ambiguous", choice: true };
  }
};

const colorOf = (optionId, name) => ({
  optionId: optionId === null || optionId === undefined || optionId === "" ? null : String(optionId),
  name: String(name ?? "").trim(),
  key: optionKey(name),
  skus: new Set(),
  review: false,
});

const assign = (colors, row) => {
  const key = optionKey(row.name);
  const byId = row.optionId === null ? [] : colors.filter((color) => color.optionId === row.optionId);
  const byName = key ? colors.filter((color) => color.key === key) : [];
  const flag = (targets) => targets.forEach((color) => { color.review = true; });
  let target;
  if (byId.length > 1) return flag(byId);
  if (byId.length === 1) {
    [target] = byId;
    if (key && target.key && key !== target.key) return flag([target, ...byName]);
  } else if (byName.length > 1) {
    return flag(byName);
  } else if (byName.length === 1) {
    [target] = byName;
    if (row.optionId !== null && target.optionId !== null) return flag([target]);
  } else {
    target = colorOf(row.optionId, row.name);
    colors.push(target);
  }
  if (row.colorSku !== null) target.skus.add(row.colorSku);
};

const resolveVariants = (tables, options) => {
  const known = (Array.isArray(tables) ? tables : []).filter(Boolean);
  const colors = (Array.isArray(options) ? options : [])
    .map((option) => (typeof option === "string" ? colorOf(null, option) : colorOf(option?.id, option?.name)))
    .filter((color) => color.key || color.optionId !== null);
  const read = known.filter(({ status }) => status === "read");
  for (const { rows } of read) for (const row of rows) assign(colors, row);
  const unresolved = read.length === 0 || read.length !== known.filter(({ status }) => status !== "absent").length;
  return {
    pricing: known.length === 0 ? "ambiguous" : worst(known.map(({ pricing }) => pricing)),
    colors: colors.map(({ optionId, name, skus, review }) => {
      const skuStatus = unresolved || review || skus.size > 1 ? "review" : skus.size === 1 ? "verified" : "missing";
      return { optionId, name, colorSku: skuStatus === "verified" ? [...skus][0] : null, skuStatus };
    }),
    choice: colors.length > 0 || known.some(({ choice }) => choice),
  };
};

module.exports = { readVariantTable, resolveVariants };
