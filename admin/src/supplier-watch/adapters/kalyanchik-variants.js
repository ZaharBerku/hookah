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
const escaped = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const alternatives = (values) => values.map(escaped).join("|");
const CURRENCY = alternatives(LABELS.currency);
const moneyPattern = (after, before) => new RegExp(`(${SIGN}\\s*)?(?:${NUMBER}\\s*(?:${after})|(?:${before})\\s*${NUMBER})`, "giu");
const MONEY = moneyPattern(CURRENCY, CURRENCY);
// In a code the letters of a currency name that run on into other letters are part of the code.
const worded = (edge) => LABELS.currency.map((name) => (/^\p{L}+$/u.test(name) ? edge(escaped(name)) : escaped(name))).join("|");
const CODE_MONEY = moneyPattern(worded((name) => `${name}(?!\\p{L})`), worded((name) => `(?<!\\p{L})${name}`));
const SIGNED_PERCENT = new RegExp(`${SIGN}\\s*${NUMBER}\\s*%`, "gu");
const AMOUNT = new RegExp(`^${SIGN}?\\s*${NUMBER}$`, "u");
const PLUS_NUMBER = /(?:^|[\s([])\+\s*\d/u;
const WORD = /\p{L}+/gu;
const LETTER_FIRST = /^\p{L}/u;
const LETTER_LAST = /\p{L}$/u;
const CODE_LETTER = "\u01c2";
const INLINE = /^(?:a|abbr|acronym|b|bdi|bdo|big|cite|code|data|dfn|em|font|i|kbd|mark|nobr|samp|small|span|strong|time|tt|u|var|wbr)$/;
const HIDING_VALUES = { display: ["none"], visibility: ["hidden", "collapse"] };
const STYLE_SWITCH = /display|visibility/i;
const STYLE_QUOTE = /\/\*|["']/;
const STYLE_GROUP = /\([^()]*\)/g;
const IMPORTANT = /!\s*important\s*$/i;

const headerKey = (text) => optionKey(text.replace(INVISIBLE, "")).replace(/\s*[:.]$/, "");

const COLUMN_KINDS = new Map(
  Object.values(LABELS.columns).flatMap((columns) =>
    Object.entries(columns).flatMap(([kind, names]) => names.map((name) => [headerKey(name), kind]))
  )
);
const namesOf = (kind) => [...COLUMN_KINDS].flatMap(([name, value]) => (value === kind ? [name] : []));
const SURCHARGE_WORDS = new Set(namesOf("surcharge"));
const PRICE_WORDS = new Set(namesOf("price"));
const PRICED_NUMBER = new RegExp(`(?<!\\p{L})(?:${alternatives(namesOf("price"))})[^\\p{L}\\d]{0,3}\\d`, "u");
const CURRENCY_MARK = new RegExp(`(?<!\\p{L})(?:${CURRENCY})(?!\\p{L})`, "iu");

const hasClass = (node, name) => Boolean(node.attribs?.class?.split(/\s+/).includes(name));
const clean = (text) => text.replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
const cleanText = (node) => clean(DomUtils.textContent(node));
const closest = (node, name) => {
  let parent = node.parent;
  while (parent && parent.name !== name) parent = parent.parent;
  return parent ?? null;
};
const worst = (levels) => {
  const ranks = levels.map((level) => (PRICING_ORDER.includes(level) ? PRICING_ORDER.indexOf(level) : PRICING_ORDER.length - 1));
  return PRICING_ORDER[Math.max(0, ...ranks)];
};

const within = (node, ancestor) => {
  let current = node;
  while (current && current !== ancestor) current = current.parent;
  return Boolean(current);
};

// The table row left open where a card was cut short: the first row on the way down to the last node read.
const lastRow = (root) => {
  let node = root;
  while (node && node.name !== "tr") node = node.lastChild;
  return node ?? null;
};

const rowsOf = (table) =>
  DomUtils.findAll((node) => node.name === "tr" && closest(node, "table") === table, table.children ?? [])
    .map((node) => ({ node, cells: (node.children ?? []).filter((cell) => cell.name === "td" || cell.name === "th") }))
    .filter(({ cells }) => cells.length > 0);

const spans = (cell) => ["colspan", "rowspan"].some((name) => Number(cell.attribs?.[name] ?? 1) !== 1);

const exactKind = (cell) => COLUMN_KINDS.get(headerKey(cleanText(cell))) ?? null;

const moneyKind = (cell) => {
  const text = optionKey(cleanText(cell));
  const words = text.match(WORD) ?? [];
  if (words.some((word) => SURCHARGE_WORDS.has(word))) return "surcharge";
  if (words.some((word) => PRICE_WORDS.has(word))) return "price";
  return CURRENCY_MARK.test(text) ? "money" : null;
};

const readColumns = (table) => {
  const [head, ...body] = rowsOf(table);
  const header = head?.cells ?? [];
  const exact = header.map(exactKind);
  return {
    top: head?.node ?? null,
    header,
    nodes: body.map(({ node }) => node),
    rows: body.map(({ cells }) => cells),
    exact,
    kinds: header.map((cell, index) => exact[index] ?? moneyKind(cell)),
  };
};

// In the text of a SKU cell (`code`) a number with a plus and nothing that names an amount is a code.
const moneyLevel = (text, code = false) => {
  const money = code ? CODE_MONEY : MONEY;
  const amounts = [...text.matchAll(money)];
  const levels = [];
  if (amounts.length > 0) levels.push(amounts.some(([, sign]) => !sign) ? "ambiguous" : "variant");
  if (text.match(SIGNED_PERCENT)) levels.push("variant");
  const rest = optionKey(text.replace(money, " ").replace(SIGNED_PERCENT, " "));
  const surcharge = (rest.match(WORD) ?? []).some((word) => SURCHARGE_WORDS.has(word));
  if (surcharge) levels.push("variant");
  if (PRICED_NUMBER.test(rest) || (!code && !surcharge && PLUS_NUMBER.test(rest))) levels.push("ambiguous");
  return worst(levels);
};

const hintsOf = (node) => [node.attribs?.title, node.attribs?.alt].filter(Boolean);

const styleState = (node, property) => {
  const raw = node.attribs?.style ?? "";
  const style = raw.replace(STYLE_GROUP, "?");
  if (raw.includes("\\") || (STYLE_SWITCH.test(raw) && (STYLE_QUOTE.test(raw) || /[()]/.test(style)))) return "unclear";
  const values = style.split(";").flatMap((declaration) => {
    const [name, ...value] = declaration.split(":");
    return name.trim().toLowerCase() === property ? [value.join(":").replace(IMPORTANT, "").trim().toLowerCase()] : [];
  });
  const hiding = values.filter((value) => HIDING_VALUES[property].includes(value)).length;
  if (values.length === 0) return "unset";
  return hiding === 0 ? "shown" : hiding === values.length ? "hidden" : "unclear";
};

const inert = (node) => {
  if (node.name === "template" || (node.name === "input" && (node.attribs?.type ?? "").toLowerCase() === "hidden")) return true;
  const display = styleState(node, "display");
  return display === "hidden" || (node.attribs?.hidden !== undefined && display === "unset");
};

// Whether a node under one hidden by `visibility` may still show: nothing in a subtree that never renders can.
const REVEALS = new WeakMap();
const reveals = (node) => {
  if (!DomUtils.isTag(node)) return false;
  if (!REVEALS.has(node)) {
    const shows = !inert(node) && (!["unset", "hidden"].includes(styleState(node, "visibility")) || (node.children ?? []).some(reveals));
    REVEALS.set(node, shows);
  }
  return REVEALS.get(node);
};

const rendering = (node) => {
  if (inert(node)) return "hidden";
  const visibility = styleState(node, "visibility");
  if (node.attribs?.hidden !== undefined || styleState(node, "display") === "unclear" || visibility === "unclear") return "unclear";
  if (visibility !== "hidden") return "shown";
  return (node.children ?? []).some(reveals) ? "unclear" : "hidden";
};

const textRuns = (node, runs, skip, omit) => {
  if (node.type === "text") runs[runs.length - 1] += node.data;
  if (node.type !== "tag") return runs;
  const skipped = Boolean(skip?.has(node));
  const inline = !skipped && INLINE.test(node.name);
  if (!inline) runs.push("");
  if (!skipped) for (const child of node.children ?? []) if (!omit?.(child)) textRuns(child, runs, skip, omit);
  if (!inline) runs.push("");
  return runs;
};

const hintTexts = (node, skip) =>
  skip?.has(node) ? [] : [...hintsOf(node), ...(node.children ?? []).flatMap((child) => hintTexts(child, skip))];

// `tight` leaves the text across inline tags unbroken, as it renders; without it every node stands apart.
const flatText = (node, skip, tight) => {
  if (skip?.has(node)) return "";
  if (node.type === "text") return node.data;
  const texts = (node.children ?? []).map((child) => flatText(child, skip, tight));
  if (!tight) return [...hintsOf(node), ...texts].join(" ");
  const text = [...hintsOf(node).map((hint) => ` ${hint} `), ...texts].join("");
  return node.type === "tag" && INLINE.test(node.name) ? text : ` ${text} `;
};

const signalLevel = (nodes, skip) => {
  const visible = nodes.reduce((runs, node) => textRuns(node, runs, skip), [""]).join(" ");
  const hints = nodes.flatMap((node) => hintTexts(node, skip));
  const level = worst([visible, ...hints].map((text) => moneyLevel(clean(text))));
  return level === "card" ? moneyLevel(clean(nodes.map((node) => flatText(node, skip)).join(" "))) : level;
};

// The text a cell shows, block by block; `unclear` tells that conflicting styles may hide or show more.
const shownRuns = (cell, doubtful = false) => {
  let unclear = false;
  const omit = (node) => {
    const state = node.type === "tag" ? rendering(node) : "shown";
    unclear ||= state === "unclear";
    return state === "hidden" || (state === "unclear" && !doubtful);
  };
  return { runs: textRuns(cell, [""], null, omit), unclear };
};

// The text of a cell as written, run by run: `own` marks the parts a fragment that may not show holds, tags and all.
// Fragments side by side make one part; its `apart` text sets the letters of one apart from the letters of the next.
const writtenParts = (node, cell, runs, own = null) => {
  const text = node.type === "text" ? node.data.replace(INVISIBLE, "") : "";
  const parts = runs[runs.length - 1];
  const last = parts[parts.length - 1];
  if (text && last && !last.own === !own) {
    const next = last.own !== own && LETTER_LAST.test(last.end) && LETTER_FIRST.test(text) ? ` ${text}` : text;
    Object.assign(last, { text: last.text + text, apart: last.apart + next, end: text, own });
  } else if (text) parts.push({ text, apart: text, end: text, own });
  if (node.type !== "tag") return runs;
  const inline = INLINE.test(node.name);
  if (!inline) runs.push([]);
  const inside = own ?? (node !== cell && rendering(node) !== "shown" ? node : null);
  for (const child of node.children ?? []) writtenParts(child, cell, runs, inside);
  if (!inline) runs.push([]);
  return runs;
};

// Where letters of such a fragment meet letters beside it, the fragment is read apart. Text that runs on into a letter
// past the fragment is no word of its own there, so a letter no label holds stands at its edge.
const fragmentsApart = (runs, read) =>
  runs
    .map((parts) =>
      parts
        .map(({ text, own, [read]: written }, index) => {
          if (!LETTER_LAST.test(text) || !LETTER_FIRST.test(parts[index + 1]?.text ?? "")) return written;
          const shown = parts[own ? index - 1 : index + 2]?.text ?? "";
          const edge = (own ? LETTER_LAST : LETTER_FIRST).test(shown) ? CODE_LETTER : "";
          return own ? `${written} ${edge}` : `${written}${edge} `;
        })
        .join("")
    )
    .join(" ");

// A SKU cell is read for an amount as it shows, with and without what conflicting styles may hide, and as written:
// there as one text and with the fragments that may not show apart from the letters they stand against.
const skuLevel = (cell) => {
  const { runs, unclear } = shownRuns(cell);
  const texts = [runs, ...(unclear ? [shownRuns(cell, true).runs] : []), textRuns(cell, [""])].map((read) => read.join(" "));
  const written = writtenParts(cell, cell, [[]]);
  const apart = ["text", "apart"].map((read) => fragmentsApart(written, read));
  const level = worst([...texts, ...apart, ...hintTexts(cell)].map((text) => moneyLevel(clean(text), true)));
  return level === "card" ? moneyLevel(clean(flatText(cell, null, true)), true) : level;
};

const cellLevel = (kind, cell) => {
  if (kind === "sku") return skuLevel(cell);
  if (kind === "price" || kind === "surcharge") return "variant";
  const text = cleanText(cell);
  if (kind === "money") return text ? "ambiguous" : "card";
  const level = signalLevel([cell]);
  return kind === null && level === "card" && AMOUNT.test(text) ? "ambiguous" : level;
};

const tablePricing = ({ header, kinds, rows, nodes }, open) => {
  const levels = header.map((cell) => signalLevel([cell]));
  const plain = ![header, ...rows].flat().some(spans);
  rows.forEach((cells, row) => {
    // The cells of a row left open stand under the first columns when no cell of the table spans.
    const leading = nodes[row] === open?.row && plain && cells.length < kinds.length;
    const aligned = (cells.length === kinds.length || leading) && !cells.some(spans);
    cells.forEach((cell, index) => levels.push(cellLevel(aligned ? kinds[index] : null, cell)));
  });
  kinds.forEach((kind, index) => {
    if (kind !== "price" && kind !== "surcharge") return;
    const amounts = rows.map((cells) => (cells[index] ? cleanText(cells[index]) : ""));
    const numeric = (text) => AMOUNT.test(text) || [...text.matchAll(MONEY)].length === 1;
    if (!amounts.every(numeric)) levels.push("ambiguous");
  });
  return worst(levels);
};

const isSwitch = (node) => node.name === "select" || (node.name === "input" && SWITCH_TYPES.has((node.attribs?.type ?? "").toLowerCase()));

const rowOptionId = (cells) => {
  const values = DomUtils.findAll(isSwitch, cells).map((input) => (input.attribs?.value ?? "").trim());
  if (values.length > 1) return undefined;
  return values[0] || null;
};

const cellNames = (cell) => {
  const names = new Map();
  for (const value of [DomUtils.textContent(cell), ...hintTexts(cell)]) {
    const name = clean(value);
    if (name && !names.has(optionKey(name))) names.set(optionKey(name), name);
  }
  return [...names.values()];
};

const skuValues = (cell) => {
  const { runs, unclear } = shownRuns(cell);
  // A cell that shows an amount beside its SKU gives no SKU: where the code ends there is a guess.
  if (unclear || moneyLevel(clean(runs.join(" ")), true) !== "card") return null;
  return [...new Set(runs.map((text) => text.replace(SKU_EDGES, "")).filter(Boolean))];
};

const tableRows = ({ header, exact: kinds, rows, nodes }, open) => {
  const column = (kind) => kinds.flatMap((value, index) => (value === kind ? [index] : []));
  const [colors, skus] = [column("color"), column("sku")];
  if (colors.length > 1 || skus.length > 1 || header.some(spans)) return null;
  const read = [];
  for (const [index, cells] of rows.entries()) {
    // A row left open is a row of the table once its own tags closed a cell for each column; nothing inside it is one.
    const left = nodes[index] === open?.row;
    if (left ? open.closed === null || open.closed < kinds.length : open && within(nodes[index], open.row)) continue;
    if (cells.length !== kinds.length || cells.some(spans)) return null;
    const optionId = rowOptionId(cells);
    const names = colors.length === 1 ? cellNames(cells[colors[0]]) : [];
    const labelled = names.length > 0;
    if (!labelled && optionId === null && cells.every((cell) => !cleanText(cell))) continue;
    if (optionId === undefined || (!labelled && optionId === null)) return null;
    const row = names.length > 1 ? { optionId, name: "", ambiguousNames: names } : { optionId, name: names[0] ?? "" };
    const values = skus.length === 1 ? skuValues(cells[skus[0]]) : [];
    if (values === null) read.push({ ...row, colorSku: null, skuReview: true });
    else for (const colorSku of values.length > 0 ? values : [null]) read.push({ ...row, colorSku });
  }
  return read;
};

// `cut` tells that the card ended inside a table row, with the number of that row's cells closed by their own tags.
const readTable = (root, cut) => {
  const nodes = root ? [root] : [];
  const row = cut ? lastRow(root) : null;
  const open = row ? { row, closed: cut.closed } : null;
  const blocks = DomUtils.findAll((node) => hasClass(node, OPTIONS_CLASS), nodes);
  const tables = new Map();
  for (const table of DomUtils.findAll((node) => node.name === "table", blocks)) {
    const columns = readColumns(table);
    if (columns.kinds.some(Boolean)) tables.set(table, columns);
  }
  const labelled = [...tables.values()];
  const found = labelled.filter(({ exact, top }) => exact.some(Boolean) && !(open && within(top, open.row)));
  const rows = found.length === 1 ? tableRows(found[0], open) : null;
  const status = found.length === 0 ? "absent" : rows ? "read" : "unreadable";
  return {
    status,
    rows: rows ?? [],
    pricing: worst([signalLevel(blocks, tables), ...labelled.map((table) => tablePricing(table, open))]),
    choice:
      labelled.some((table) => table.rows.length > 0) ||
      DomUtils.existsOne(isSwitch, blocks) ||
      DomUtils.existsOne((node) => hasClass(node, CHOICE_CLASS), nodes),
  };
};

const readVariantTable = (root, cut = null) => {
  try {
    return readTable(root, cut);
  } catch {
    return { status: "unreadable", rows: [], pricing: "ambiguous", choice: true };
  }
};

const idOf = (value) => (value === null || value === undefined || value === "" ? null : String(value));
const sole = (values) => (values?.size === 1 ? [...values][0] : null);

const colorOf = (optionId, name, listed) => ({
  optionId: idOf(optionId),
  name: String(name ?? "").trim(),
  key: optionKey(name),
  listed,
  ids: new Set(),
  skus: new Set(),
  review: false,
});

const rowEvidence = (row) => {
  const names = (Array.isArray(row.ambiguousNames) ? row.ambiguousNames : [row.name])
    .map((name) => String(name ?? "").trim())
    .filter((name) => optionKey(name));
  return { id: idOf(row.optionId), names, keys: [...new Set(names.map(optionKey))], sku: row.colorSku ?? null, review: row.skuReview === true };
};

const assign = (colors, rows) => {
  const listed = [...colors];
  const namesById = new Map();
  const claim = (id, key) => {
    if (id !== null && key) namesById.set(id, (namesById.get(id) ?? new Set()).add(key));
  };
  for (const color of listed) claim(color.optionId, color.key);
  const spellings = new Map();
  for (const row of rows) {
    for (const key of row.keys) claim(row.id, key);
    for (const name of row.names) if (!spellings.has(optionKey(name))) spellings.set(optionKey(name), name);
  }
  const disputedIds = new Set([...namesById].flatMap(([id, keys]) => (keys.size > 1 ? [id] : [])));
  const disputedKeys = new Set([...disputedIds].flatMap((id) => [...namesById.get(id)]));
  const flag = (targets) => targets.forEach((color) => { color.review = true; });
  const unlisted = new Map();
  const slot = (key) => {
    if (!unlisted.has(key)) {
      unlisted.set(key, colorOf(null, spellings.get(key) ?? "", false));
      colors.push(unlisted.get(key));
    }
    return [unlisted.get(key)];
  };

  for (const row of rows) {
    if (row.keys.length > 1) {
      row.keys.forEach((key) => disputedKeys.add(key));
      continue;
    }
    const key = row.keys[0] ?? sole(namesById.get(row.id)) ?? "";
    const byId = row.id === null ? [] : listed.filter((color) => color.optionId === row.id);
    const byName = byId.length > 0 || !key ? [] : listed.filter((color) => color.key === key);
    let targets = byId.length > 0 ? byId : byName;
    if (targets.length === 0 && (key || row.id !== null)) targets = slot(key || `\u0000${row.id}`);
    if (targets.length > 1 || row.review) flag(targets);
    if (targets.length !== 1 || disputedIds.has(row.id)) continue;
    if (byId.length === 0 && row.id !== null) targets[0].ids.add(row.id);
    if (row.sku !== null) targets[0].skus.add(row.sku);
  }

  for (const color of colors) {
    const ids = new Set(color.optionId === null ? color.ids : [color.optionId, ...color.ids]);
    if (ids.size > 1 || disputedIds.has(color.optionId) || disputedKeys.has(color.key)) color.review = true;
    if (!color.listed) color.optionId = sole(ids);
  }
};

const resolveTables = (tables, options) => {
  const known = tables.filter(Boolean);
  const colors = (Array.isArray(options) ? options : [])
    .map((option) => (typeof option === "string" ? colorOf(null, option, true) : colorOf(option?.id, option?.name, true)))
    .filter((color) => color.key || color.optionId !== null);
  const read = known.filter(({ status }) => status === "read");
  assign(colors, read.flatMap(({ rows }) => rows).map(rowEvidence));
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

// Tables of cards that were not read whole (`parts`) dispute what the whole tables show and add nothing to it: a colour
// loses its SKU when the parts disagree about it, a price sign or a choice on a part counts, a missing SKU stays missing.
const resolveVariants = (tables, options, parts) => {
  const read = Array.isArray(tables) ? tables : [];
  const whole = resolveTables(read, options);
  const seen = (Array.isArray(parts) ? parts : []).filter(Boolean);
  if (seen.length === 0) return whole;
  const all = resolveTables([...read, ...seen], options).colors;
  const same = (color, other) => other !== undefined && other.optionId === color.optionId && other.name === color.name;
  const colors = whole.colors.map((color, index) => {
    const matches = same(color, all[index]) ? [all[index]] : all.filter((other) => same(color, other));
    const agreed = matches.length === 1 && matches[0].skuStatus !== "review";
    return agreed || color.skuStatus === "review" ? color : { ...color, colorSku: null, skuStatus: "review" };
  });
  return {
    pricing: worst([whole.pricing, ...seen.map(({ pricing }) => pricing)]),
    colors,
    choice: whole.choice || seen.some(({ choice }) => choice === true),
  };
};

module.exports = { readVariantTable, resolveVariants };
