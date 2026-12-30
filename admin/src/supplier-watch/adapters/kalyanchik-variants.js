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
// Stands at each edge of a fragment that is not rendered and for a hint that names no part of an amount: a word may
// end there, and an amount may run on across it.
const MARK = "\u2060";
const GAP = `[\\s${MARK}]*`;
// In a SKU cell read for its code: a digit and a sign that are not rendered, and each edge between what is rendered and
// what is not. Across such an edge a number runs on only where its decimal separator leaves it open; no edge is written
// where figures that are not rendered meet the figures shown after them inside a code.
const HIDDEN_DIGIT = "\ue000";
const HIDDEN_SIGN = "\ue001";
const EDGE = "\ue002";
// The end of a line inside what is not rendered: it parts an amount like a space, and no number runs on across it.
const LINE = "\ue003";
const BLANK = `\\s${MARK}${LINE}`;
const numberOf = (digit, edge = "") =>
  `[${digit}][${digit} \\u00a0\\u2009\\u202f${MARK}]*(?:${edge && `${edge}?`}[.,][${MARK}${edge}]*[${digit}]+(?:${MARK}+[${digit}]+)*)?`;
const NUMBER = numberOf("\\d");
const SIGN = "[+\\u2212\\u2013-]";
const escaped = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const lettersOf = (word, joint) => [...word].map(escaped).join(joint);
const across = (word) => lettersOf(word, `${MARK}*`);
const CURRENCY = LABELS.currency.map(across).join("|");
const moneyPattern = (after, before, number = NUMBER) => new RegExp(`(${SIGN}${GAP})?(?:${number}${GAP}(?:${after})|(?:${before})${GAP}${number})`, "giu");
const MONEY = moneyPattern(CURRENCY, CURRENCY);
// In a code the letters of a currency name that run on into other letters are part of the code.
const worded = (edge, spell = across) => LABELS.currency.map((name) => (/^\p{L}+$/u.test(name) ? edge(spell(name)) : escaped(name))).join("|");
const CODE_CURRENCY = [worded((name) => `${name}(?!\\p{L})`), worded((name) => `(?<!\\p{L})${name}`)];
const CODE_MONEY = moneyPattern(...CODE_CURRENCY);
const SIGNED_PERCENT = new RegExp(`${SIGN}${GAP}${NUMBER}${GAP}%`, "gu");
const MARKED_SPACE = new RegExp(`${MARK}*(?:\\s${MARK}*)+`, "g");
const MARK_RUN = new RegExp(`${MARK}{2,}`, "g");
const MARK_EDGES = new RegExp(`^${MARK}+|${MARK}+$`, "g");
const AMOUNT = new RegExp(`^${SIGN}?\\s*${NUMBER}$`, "u");
const PLUS_NUMBER = /(?:^|[\s([])\+\s*\d/u;
const WORD = /\p{L}+/gu;
const LETTER_FIRST = /^\p{L}/u;
const LETTER_LAST = /\p{L}$/u;
const CODE_LETTER = "\u01c2";
// A currency name by its letters as written across the edges inside it, or as shown around what is not rendered. It ends
// where no letter follows and no letters shown after the next edge run on from those shown before it.
const JOINT = `${CODE_LETTER}?${EDGE}${CODE_LETTER}?`;
const UNSHOWN_PART = `${CODE_LETTER}${EDGE}[^${EDGE}]*${EDGE}${CODE_LETTER}`;
const SPLIT_CURRENCY = worded((name) => `${name}(?!\\p{L}|${EDGE}${CODE_LETTER})`, (name) => lettersOf(name, `(?:${MARK}|${UNSHOWN_PART}|${JOINT})*`));
// The same name where its letters do not stand side by side: an edge inside it tells that the cell shows some of them.
const PART_CURRENCY = `(?!${CODE_CURRENCY[0]})(?:${SPLIT_CURRENCY})`;
const INLINE = /^(?:a|abbr|acronym|b|bdi|bdo|big|cite|code|data|dfn|em|font|i|kbd|mark|nobr|samp|small|span|strong|time|tt|u|var|wbr)$/;
// The tags that stand in a line of their own and the `display` modes that give a tag such a line or take it away.
const BLOCK = /^(?:address|article|aside|blockquote|caption|center|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hgroup|hr|li|main|menu|nav|ol|optgroup|option|p|pre|search|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)$/;
const BLOCK_DISPLAY = /^(?:block|flex|flow-root|grid|list-item|table(?:-(?:caption|cell|column|column-group|footer-group|header-group|row|row-group))?)$/;
const LINE_DISPLAY = /^(?:inline(?:-(?:block|flex|grid|table))?|contents|ruby(?:-(?:base|text))?)$/;
// Stands in a colour name where a sign hidden by `visibility` keeps its room between the parts shown around it.
const HOLE = "\u0000";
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
const wordsOf = (kind) => `(?<!\\p{L})(?:${namesOf(kind).map(across).join("|")})`;
const SURCHARGE = new RegExp(`${wordsOf("surcharge")}(?!\\p{L})`, "u");
// The recommended price label stands for a price word too, however its letters are spaced or parted between lines.
const RECOMMENDED_WORDS = LABELS.recommendedPrice.map((word) => lettersOf(word, `[${BLANK}]*`));
const PRICE_TERM = `(?<!\\p{L})(?:${[...namesOf("price").map(across), ...RECOMMENDED_WORDS].join("|")})`;
// Whatever spaces, marks and signs part the term from its number, only a letter ends the search for it.
const PRICED_NUMBER = new RegExp(`${PRICE_TERM}[^\\p{L}\\d]*\\d`, "u");
// The amounts of a SKU cell: by a currency, by a signed percent, by a word for a price or a surcharge before its number.
const amountsOf = (number, sign, gap, ends) => [
  `(?:${sign}${gap})?(?:${number}${gap}(?:${CODE_CURRENCY[0]})|(?:${CODE_CURRENCY[1]})${gap}${number})`,
  `${sign}${gap}${number}${gap}%`,
  `(?:${PRICE_TERM}|${wordsOf("surcharge")})[^\\p{L}\\d${ends}]*${number}`,
];
// An amount stands whole in what is not rendered when no sign shown before it, no figure shown across a decimal
// separator or right after the last of its figures on their line and no currency or percent sign shown right after
// them, whole or in part, is a part of it; any other amount of the cell is made with what the cell shows.
const UNSHOWN_NUMBER =
  `(?<!${HIDDEN_DIGIT}|\\d[${MARK}${EDGE}]*[.,]${EDGE}?)${numberOf(HIDDEN_DIGIT)}` +
  `(?!${HIDDEN_DIGIT}|[${HIDDEN_DIGIT}\\s${MARK}.,]*(?:\\d|${EDGE}?[.,][${MARK}${EDGE}]*\\d)` +
  `|[${HIDDEN_DIGIT}${BLANK}.,]*(?:${EDGE}[${BLANK}${EDGE}]*(?:%|${SPLIT_CURRENCY})|${PART_CURRENCY}))`;
const UNSHOWN_AMOUNTS = amountsOf(UNSHOWN_NUMBER, HIDDEN_SIGN, `[${BLANK}]*`, `${HIDDEN_DIGIT}${EDGE}`).map(
  (amount) => new RegExp(`(?<!${SIGN}[${BLANK}${EDGE}]*)${amount}`, "gu")
);
const CELL_AMOUNTS = amountsOf(numberOf(`\\d${HIDDEN_DIGIT}`, EDGE), `(?:${SIGN}|${HIDDEN_SIGN})`, `[${BLANK}${EDGE}]*`, HIDDEN_DIGIT).map(
  (amount) => new RegExp(amount, "gu")
);
const without = (amounts, text) => amounts.reduce((left, amount) => left.replace(amount, CODE_LETTER), text);
const SIGNS = new RegExp(SIGN, "gu");
const DECIMAL_JOINT = new RegExp(`\\d(?:[.,]${EDGE}|${EDGE}[.,])\\d`);
const HIDDEN_DIGIT_LAST = new RegExp(`${HIDDEN_DIGIT}$`);
// An edge between letters, with the letter a code leaves there: the letters on its two sides may be one word.
const WORD_JOINT = new RegExp(`(?<=\\p{L})${JOINT}(?=\\p{L})`, "gu");
// A figure after a space or a decimal separator, or a plus sign, may be what an amount left in the code a cell shows.
const CODE_PARTS = /[\s.,]+/;
const oneCode = (text) => !text.includes("+") && text.split(CODE_PARTS).filter((part) => /\d/.test(part)).length < 2;
const CURRENCY_MARK = new RegExp(`(?<!\\p{L})(?:${CURRENCY})(?!\\p{L})`, "iu");
// A hint names a part of an amount by a pricing term that stands as a word, or by a figure where it holds no word:
// beside a word no pricing label names, a figure is a part of that name.
const HINT_TERM = new RegExp(`${worded((name) => `(?<!\\p{L})${name}(?!\\p{L})`)}|(?:${PRICE_TERM}|${wordsOf("surcharge")})(?!\\p{L})`, "iu");
const HINT_FIGURE = new RegExp(`[\\d%]|${SIGN}$`, "u");
const LETTER = /\p{L}/u;
const LETTERS_FIRST = /^\p{L}+/u;
const LETTERS_LAST = /\p{L}+$/u;
const SIGN_LAST = new RegExp(`${SIGN}\\s*$`, "u");
const NUMBER_LAST = new RegExp(`(?:(?<!\\S)${SIGN}\\s*)?\\d+[.,]?$`, "u");
const NUMBER_OPEN = new RegExp(`(?:\\d[.,]?|${SIGN})\\s*$`, "u");
const NUMBER_ON = /^\s*(?:[.,]\s*)?\d/u;
const FIGURES_FIRST = /^[.,]?\d+/;
const FIGURE = /\d/;
const amountPart = (hint) => HINT_TERM.test(hint) || (!LETTER.test(hint) && HINT_FIGURE.test(hint));
// A piece of text with the letters that run on into it on either side: the whole word it is a part of.
const wholeWord = (before, text, after) =>
  `${(LETTER_FIRST.test(text) && before.match(LETTERS_LAST)?.[0]) || ""}${text}${(LETTER_LAST.test(text) && after.match(LETTERS_FIRST)?.[0]) || ""}`;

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

const restOf = (text, money) => optionKey(text.replace(money, " ").replace(SIGNED_PERCENT, " "));
const pricedNumber = (text, money) => PRICED_NUMBER.test(restOf(text, money));

// In the text of a SKU cell (`code`) a number with a plus and nothing that names an amount is a code.
const moneyLevel = (text, code = false, plus = !code) => {
  const money = code ? CODE_MONEY : MONEY;
  const amounts = [...text.matchAll(money)];
  const levels = [];
  if (amounts.length > 0) levels.push(amounts.some(([, sign]) => !sign) ? "ambiguous" : "variant");
  if (text.match(SIGNED_PERCENT)) levels.push("variant");
  const rest = restOf(text, money);
  const surcharge = SURCHARGE.test(rest);
  if (surcharge) levels.push("variant");
  if (PRICED_NUMBER.test(rest) || (plus && !surcharge && PLUS_NUMBER.test(rest))) levels.push("ambiguous");
  return worst(levels);
};

const hintsOf = (node) => [node.attribs?.title, node.attribs?.alt].filter(Boolean);

// The values a style gives a property, `null` where the style cannot be told apart.
const styleValues = (node, property) => {
  const raw = node.attribs?.style ?? "";
  const style = raw.replace(STYLE_GROUP, "?");
  if (raw.includes("\\") || (STYLE_SWITCH.test(raw) && (STYLE_QUOTE.test(raw) || /[()]/.test(style)))) return null;
  return style.split(";").flatMap((declaration) => {
    const [name, ...value] = declaration.split(":");
    return name.trim().toLowerCase() === property ? [value.join(":").replace(IMPORTANT, "").trim().toLowerCase()] : [];
  });
};

const styleState = (node, property) => {
  const values = styleValues(node, property);
  if (values === null) return "unclear";
  const hiding = values.filter((value) => HIDING_VALUES[property].includes(value)).length;
  if (values.length === 0) return "unset";
  return hiding === 0 ? "shown" : hiding === values.length ? "hidden" : "unclear";
};

// Only `visible` surely shows again what an ancestor hides by `visibility`.
const showsAgain = (node) => {
  const values = styleValues(node, "visibility") ?? [];
  return values.length > 0 && values.every((value) => value === "visible");
};

// Whether a tag parts the text around it, by its `display` or else by its name; `null` where the style cannot tell.
// Only a block parts `words`, those of a name or of an amount: a code ends at any tag but a plain inline one.
const partsText = (node, words = false) => {
  if (node.name === "br") return true;
  const values = styleValues(node, "display");
  if (values === null) return null;
  const modes = values.flatMap((value) => (BLOCK_DISPLAY.test(value) ? [true] : LINE_DISPLAY.test(value) ? [false] : []));
  if (modes.length === 0) return words ? BLOCK.test(node.name) : !INLINE.test(node.name);
  return modes.every((mode) => mode === modes[0]) ? modes[0] : null;
};
const inLine = (node, words) => partsText(node, words) === false;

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

// Whether the text right under a node shows where the text around the node does (`seen`), `null` where nothing under
// it can show. A node hidden by `visibility` hides its own text and not a descendant that is shown again.
const sightOf = (node, state, seen, doubtful) => {
  if (state === "hidden") return null;
  if (state === "unclear" && !doubtful) {
    const boxless = node.attribs?.hidden !== undefined || styleState(node, "display") === "unclear";
    return boxless || !(node.children ?? []).some(reveals) ? null : false;
  }
  const visibility = styleState(node, "visibility");
  if (visibility === "unset") return seen;
  return visibility !== "hidden" && (doubtful || seen || showsAgain(node));
};

// The text of a node as written, block by block, without the nodes in `passed`.
const textRuns = (node, runs, passed, words) => {
  if (node.type === "text") runs[runs.length - 1] += node.data;
  if (node.type !== "tag" || passed.has(node)) return runs;
  const inline = inLine(node, words);
  if (!inline) runs.push("");
  for (const child of node.children ?? []) textRuns(child, runs, passed, words);
  if (!inline) runs.push("");
  return runs;
};

const hintTexts = (node, skip) =>
  skip?.has(node) ? [] : [...hintsOf(node), ...(node.children ?? []).flatMap((child) => hintTexts(child, skip))];

// The hints that name a part of an amount: text that is not rendered, where its tag stands. Any other hint names none.
const amountHints = (hints) => hints.map((hint) => hint.replace(INVISIBLE, "")).filter((hint) => amountPart(optionKey(hint)));

// Spaces alone between two fragments that are not rendered part nothing: the fragments stand side by side.
const spaceBetween = (pieces, index, unshown) =>
  !unshown(pieces[index]) && !pieces[index].text.trim() && [index - 1, index + 1].every((at) => pieces[at] && unshown(pieces[at]));

const flatText = (node, skip) => {
  if (skip?.has(node)) return "";
  if (node.type === "text") return node.data;
  return [...amountHints(hintsOf(node)), ...(node.children ?? []).map((child) => flatText(child, skip))].join(" ");
};

// The text of a cell as written with each hint that names a part of an amount where it stands, unless `bare`, and a mark
// at each edge of a tag that ends a code and no word, if rendered. A fragment passed over leaves its amount hints.
const hintedText = (cell, passed, words, skip = null, bare = false) => {
  const placed = (hints) => (bare ? "" : amountHints(hints).map((hint) => ` ${hint} `).join(""));
  const read = (node) => {
    if (node.type === "text") return node.data.replace(INVISIBLE, "");
    if (skip?.has(node)) return "";
    if (passed?.has(node)) return placed(hintTexts(node));
    const gone = node.type === "tag" && rendering(node) === "hidden";
    const held = (node.children ?? []).map(read).join("");
    const text = `${placed(hintsOf(node))}${gone ? held.replace(MARK_EDGES, "") : held}`;
    if (node.type !== "tag" || !inLine(node, words)) return ` ${text} `;
    return inLine(node, false) || gone ? text : `${MARK}${text}${MARK}`;
  };
  return read(cell).replace(MARK_RUN, MARK).replace(MARKED_SPACE, " ").trim();
};

// Whether a node hidden by `visibility` still takes room: it holds text outside what never renders.
const takesRoom = (node) =>
  node.type === "text" ? node.data.replace(INVISIBLE, "") !== "" : DomUtils.isTag(node) && !inert(node) && node.children.some(takesRoom);

// The text of a node without the figures at its start that `cuts` counts.
const uncut = (node, cuts) => node.data.replace(INVISIBLE, "").slice(cuts.get(node));

// The text a cell shows, block by block; `unclear` tells that conflicting styles may hide, show or part more.
// `hole` stands where text hidden by `visibility` keeps its room.
const shownRuns = (cell, doubtful = false, skip = null, runs = [""], words = false, hole = "", cuts = null) => {
  let unclear = false;
  const put = (text) => {
    runs[runs.length - 1] += text;
  };
  const read = (node, seen) => {
    if (node.type === "text") put(seen ? (cuts?.has(node) ? uncut(node, cuts) : node.data) : hole && takesRoom(node) ? hole : "");
    if (node.type !== "tag") return;
    const skipped = Boolean(skip?.has(node));
    const parts = skipped || partsText(node, words);
    unclear ||= parts === null;
    const inline = parts === null ? !doubtful : !parts;
    if (!inline) runs.push("");
    for (const child of skipped ? [] : node.children ?? []) {
      const state = child.type === "tag" ? rendering(child) : "shown";
      unclear ||= state === "unclear";
      const sight = child.type === "tag" ? sightOf(child, state, seen, doubtful) : seen;
      if (sight !== null) read(child, sight);
      else if (hole && state === "hidden" && takesRoom(child)) put(hole);
    }
    if (!inline) runs.push("");
  };
  read(cell, true);
  return { runs, unclear };
};

// The text nodes hold as written, block by block, each piece with whether it surely shows and the innermost fragment
// that is not rendered around it (`part`). What never renders makes no block of its own: a `gap` piece ends its lines.
const writtenRuns = (nodes, skip = null, words = false) => {
  const runs = [[]];
  const read = (node, seen, boxed, part = null) => {
    const put = (text, gap = false) => runs[runs.length - 1].push({ text, shown: seen === true, part, gap, node });
    if (node.type === "text") put(node.data.replace(INVISIBLE, ""));
    if (node.type !== "tag") return;
    const skipped = Boolean(skip?.has(node));
    const inline = !skipped && inLine(node, words);
    const edge = () => (inline ? null : skipped || boxed ? runs.push([]) : put("", true));
    edge();
    for (const child of skipped ? [] : node.children ?? []) {
      const tag = child.type === "tag";
      const state = tag ? rendering(child) : "shown";
      const sight = tag && seen !== null ? sightOf(child, state, seen, false) : seen;
      read(child, sight, boxed && !(tag && inert(child)), state === "shown" ? part : child);
    }
    edge();
  };
  for (const node of nodes) read(node, true, true);
  return runs;
};

// Whether the figures after a text are a number of their own: no decimal separator leaves one open at the edge before them.
const numberAfter = (text, after) => NUMBER_ON.test(after) && !DECIMAL_JOINT.test(`${text}${EDGE}${after}`);

// What follows a text up to the end of an amount that begins in the text: the two hold one amount. None begins there
// after a sign or where a number left open before the text runs on into it or into the figures after it, and none ends
// where another number follows the last of its `lines`.
const amountEnd = (before, text, after, money, lines) => {
  const [from, to] = [before.length, before.length + text.length];
  const runsOn = NUMBER_OPEN.test(before) && (NUMBER_ON.test(text) || NUMBER_ON.test(after));
  const apart = !SIGN_LAST.test(before) && !runsOn && !numberAfter(lines, after);
  const found = apart ? [money, SIGNED_PERCENT].flatMap((amount) => [...`${before}${text}${after}`.matchAll(amount)]) : [];
  return after.slice(0, Math.max(0, ...found.map(({ 0: amount, index }) => (index >= from && index < to ? index + amount.length - to : 0))));
};

// The figures a text begins with, as far as the pieces hold them: each piece is cut by those it holds.
const takeFigures = (text, pieces, cuts) => {
  const figures = text.match(FIGURES_FIRST)?.[0] ?? "";
  let taken = 0;
  for (const { text: held, node } of pieces) {
    const count = Math.min(figures.length - taken, held.length);
    if (count > 0) cuts.set(node, count);
    taken += count;
  }
  return figures.slice(0, taken);
};

// The text as written without what is not rendered and names no part of an amount, even in the whole word around it.
// `apart` holds it alone, whole and line by line, from the sign it follows unless a number shown after it takes that sign,
// to the end of the amount it begins. `cuts` counts the figures a text node shows first that end the number of such an
// amount: they are read with the fragment and are no number of their own.
const markedText = (nodes, skip, words, code = false) => {
  const apart = [];
  const cuts = new Map();
  const marked = (written) => {
    const groups = [];
    const pieces = written.filter((piece, index) => !spaceBetween(written, index, ({ shown }) => !shown));
    for (const piece of pieces) {
      const { text, shown, part, gap } = piece;
      const last = groups[groups.length - 1];
      const line = gap ? " " : text;
      if (last?.shown !== shown) groups.push({ text, shown, split: text, lines: line, part, pieces: [piece] });
      else Object.assign(last, { text: last.text + text, split: `${last.split}${last.part === part ? "" : MARK}${text}`, lines: last.lines + line, part, pieces: [...last.pieces, piece] });
    }
    return groups.map(({ text, shown, split, lines, pieces: held }, index) => {
      if (shown) return held.map((piece) => piece.text.slice(cuts.get(piece.node) ?? 0)).join("");
      const [before, after] = [groups.slice(0, index), groups.slice(index + 1)].map((side) => side.map((group) => group.text).join(""));
      const stays = amountPart(optionKey(wholeWord(before, text, after)));
      // A number its decimal separator leaves open at an edge of the fragment is one number: the figures shown after
      // it take no sign from it, and the fragment is read with the figures shown before it.
      const taken = numberAfter(text, after);
      const open = !NUMBER_ON.test(after) && DECIMAL_JOINT.test(`${before}${EDGE}${text}`) ? before.match(NUMBER_LAST)[0] : "";
      const sign = `${taken ? "" : before.match(SIGN_LAST)?.[0] ?? ""}${open}`;
      const end = amountEnd(before, text, after, code ? CODE_MONEY : MONEY, lines);
      apart.push(`${stays ? `${sign}${text}` : split}${end}`);
      if (lines !== text) apart.push(`${sign}${lines}${end}`);
      const closing = takeFigures(end, groups[index + 1]?.pieces ?? [], cuts);
      return stays ? `${text}${closing}` : "";
    }).join("");
  };
  return { text: writtenRuns(nodes, skip, words).map(marked).join(" "), apart, cuts };
};

// What the nodes show, without and with what conflicting styles may hide and without the figures in `cuts`.
const shownTexts = (nodes, skip, words, cuts = null) =>
  [false, true].map((doubtful) => nodes.reduce((runs, node) => shownRuns(node, doubtful, skip, runs, words, "", cuts).runs, [""]).join(" "));

// The amount of a text by its whole words, else by the stricter edges of a code, else by a last reading if given.
const wordsFirst = (level, last = () => "card") =>
  [() => level(true), () => level(false), last].reduce((found, read) => (found === "card" ? read() : found), "card");

// An amount is looked for in the text as it shows, as written, in each fragment that is not rendered and in each hint:
// no reading hides another.
const signalLevel = (nodes, skip) => {
  const hints = nodes.flatMap((node) => hintTexts(node, skip));
  const level = (words) => {
    const { text, apart, cuts } = markedText(nodes, skip, words);
    return worst([
      ...[text, ...shownTexts(nodes, skip, words, cuts), ...hints].map((read) => moneyLevel(clean(read))),
      ...apart.map((read) => moneyLevel(clean(read), false, false)),
    ]);
  };
  // A hint that names a part of an amount counts where it stands as text that is not rendered would, whatever names no
  // amount there giving way to it, and then whatever holds no figure under it: what the text makes with its hints and
  // not without them adds to what is found.
  const placed = (words, bare, hints) => worst(nodes.map((node) => moneyLevel(hintedText(node, passedOver(node, words, true, hints), words, skip, bare))));
  const added = wordsFirst((words) =>
    worst(
      [false, true].map((hints) => {
        const [bare, hinted] = [true, false].map((without) => placed(words, without, hints));
        return worst([bare, hinted]) === bare ? "card" : hinted;
      })
    )
  );
  const found = worst([wordsFirst(level, () => moneyLevel(clean(nodes.map((node) => flatText(node, skip)).join(" ")))), added]);
  // Beside a surcharge a price term still names a number of its own where a hint, a tag that ends a code or an edge
  // between fragments that are not rendered sets it apart.
  const own = () => [...nodes.map((node) => hintedText(node, passedOver(node, true), true, skip)), ...markedText(nodes, skip, true).apart];
  return found === "variant" && own().some((read) => pricedNumber(read, MONEY)) ? "ambiguous" : found;
};

// The text of a cell as written, a mark at each edge of a fragment that is not rendered and a letter no label holds where
// the letters of a code meet across one. `masked` marks off its digits, signs, edges and line ends and adds the amount
// hints that `hinted` takes.
const writtenText = (cell, passed, words, masked = false, hinted = () => true) => {
  const runs = [[]];
  let [edge, added] = [false, 0];
  const add = (data, own) => {
    const text = (own && masked ? data.replace(/\d/g, HIDDEN_DIGIT).replace(SIGNS, HIDDEN_SIGN) : data).replace(INVISIBLE, "");
    const pieces = runs[runs.length - 1];
    const last = pieces[pieces.length - 1];
    if (!text) return;
    if (last && last.own === own && !(own && edge)) last.text += text;
    else pieces.push({ text, own });
    [edge, added] = [false, added + 1];
  };
  const hint = (hints) => masked && amountHints(hints).filter(hinted).forEach((text) => add(` ${text} `, true));
  const walk = (node, own) => {
    if (node.type === "text") add(node.data, own);
    if (node.type !== "tag") return;
    if (passed?.has(node)) return hint(hintTexts(node));
    const apart = node !== cell && rendering(node) !== "shown";
    const gone = own || apart;
    const line = !inLine(node, words);
    const parts = line && !(masked && gone);
    const [open, before] = [edge, added];
    const end = () => (parts ? runs.push([]) : line && add(LINE, true));
    end();
    edge ||= apart;
    hint(hintsOf(node));
    for (const child of node.children ?? []) walk(child, gone);
    end();
    if (apart) edge = added > before || open;
  };
  walk(cell, false);
  const written = (pieces) => {
    const texts = pieces.map(({ text }) => text);
    let last = null;
    pieces.forEach(({ text, own }, index) => {
      if (own) return;
      if (last !== null && LETTER_LAST.test(pieces[last].text) && LETTER_FIRST.test(text)) {
        if (masked || LETTER_FIRST.test(pieces[last + 1].text)) texts[last] += CODE_LETTER;
        if (masked || LETTER_LAST.test(pieces[index - 1].text)) texts[index] = CODE_LETTER + texts[index];
      }
      last = index;
    });
    const kept = pieces.flatMap(({ own }, index) => (spaceBetween(pieces, index, (piece) => piece.own) ? [] : [{ own, text: texts[index] }]));
    // Inside a code, where something shows before them, hidden figures run on into the figures shown right after them.
    const runsOn = (index) =>
      kept[index - 1].own && HIDDEN_DIGIT_LAST.test(kept[index - 1].text) && /^\d/.test(kept[index].text) && kept.slice(0, index - 1).some((piece) => !piece.own && piece.text.trim());
    const joint = (index) => (index === 0 ? "" : !masked || kept[index].own === kept[index - 1].own ? MARK : runsOn(index) ? "" : EDGE);
    return kept.map((piece, index) => `${joint(index)}${piece.text}`).join("");
  };
  return runs.map(written).join(" ").replace(MARKED_SPACE, " ").trim();
};

// The fragments of a cell that are not rendered, name no part of an amount by their text, whole, line by line and with the
// letters around them, and stand inside a number or after its sign, or hold no figure under a hint that names such a part;
// `all` of those that name none, wherever they stand. With `hints` the fragments under such a hint give way to it
// whatever their letters name: the hint is read in their place beside the reading that keeps them.
const passedOver = (cell, words, all = false, hints = false) => {
  const parts = [];
  const walk = (node) => {
    if (node.type === "text") parts.push({ text: node.data.replace(INVISIBLE, "") });
    if (node.type !== "tag") return;
    if (node !== cell && rendering(node) === "hidden") {
      const text = DomUtils.textContent(node).replace(INVISIBLE, "");
      const lines = [true, false].map((mode) => writtenText(node, new Set(), mode));
      const named = [text, ...lines].some((read) => amountPart(optionKey(read)));
      const hinted = !HINT_FIGURE.test(text.trim()) && amountHints(hintTexts(node)).length > 0;
      if (text.trim()) parts.push({ text, node, named, hinted });
      return;
    }
    const apart = !inLine(node, words);
    if (apart) parts.push({ text: " ", edge: true });
    for (const child of node.children ?? []) walk(child);
    if (apart) parts.push({ text: " ", edge: true });
  };
  walk(cell);
  // Fragments side by side, with no more than spaces between them, may hold the letters of one term: none is passed over.
  const runs = [[]];
  for (const part of parts) {
    if (part.node) runs[runs.length - 1].push(part);
    else if (part.edge || part.text.trim()) runs.push([]);
  }
  for (const run of runs) {
    const named = amountPart(optionKey(run.map(({ text }) => text).join(MARK)));
    for (const part of run) part.named ||= named;
  }
  const texts = parts.map(({ text }) => text);
  const sides = (index) => [texts.slice(0, index), texts.slice(index + 1)].map((side) => side.join(""));
  for (const [index, part] of parts.entries()) {
    if (part.node) part.named ||= amountPart(optionKey(wholeWord(sides(index)[0], part.text, sides(index)[1])));
  }
  const passes = ({ node, named, hinted }) => Boolean(node) && (!named || (hints && hinted));
  const around = (side) => side.map((part) => (passes(part) ? "" : part.text)).join("");
  const inside = (index) => NUMBER_OPEN.test(around(parts.slice(0, index))) && NUMBER_ON.test(around(parts.slice(index + 1)));
  return new Set(parts.flatMap((part, index) => (passes(part) && (all || part.hinted || inside(index)) ? [part.node] : [])));
};

// A SKU cell is read for an amount as it shows, with and without what conflicting styles may hide, as written, by each hint
// and each amount that is not rendered alone, with the hints where they stand, beside and in place of what they stand on,
// and with what is not rendered marked off.
const skuLevel = (cell) =>
  wordsFirst((words) => {
    const { runs, unclear } = shownRuns(cell, false, null, [""], words);
    const [passed, hinted] = [false, true].map((hints) => passedOver(cell, words, false, hints));
    const texts = [runs, ...(unclear ? [shownRuns(cell, true, null, [""], words).runs] : []), textRuns(cell, [""], passed, words)].map((read) => read.join(" "));
    const placed = [passed, hinted].map((over) => hintedText(cell, over, words));
    const read = [...[...texts, ...hintTexts(cell), ...markedText([cell], null, words, true).apart].map(clean), ...placed, writtenText(cell, passed, words)];
    return worst(read.map((text) => moneyLevel(text, true)));
  });

const cellLevel = (kind, cell) => {
  if (kind === "sku") return skuLevel(cell);
  if (kind === "price" || kind === "surcharge") return "variant";
  const text = cleanText(cell);
  if (kind === "money") return text ? "ambiguous" : "card";
  const level = signalLevel([cell]);
  const alone = [text, ...shownTexts([cell]).map(clean)].some((read) => AMOUNT.test(read));
  return kind === null && level === "card" && alone ? "ambiguous" : level;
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

const newNames = (values, known = []) => {
  const names = new Map(known.map((name) => [optionKey(name), name]));
  for (const name of values.map(clean)) if (name && !names.has(optionKey(name))) names.set(optionKey(name), name);
  return [...names.values()].slice(known.length);
};

const shownText = (cell, doubtful) => shownRuns(cell, doubtful).runs.join(" ");
const writtenName = (cell) => writtenRuns([cell], null, true).map((pieces) => pieces.map(({ text }) => text).join("")).join(" ");

// A sign hidden by `visibility` between the parts a cell shows leaves the name one word or two.
const spellings = (text) => (text.includes(HOLE) ? [text.replaceAll(HOLE, ""), text.replaceAll(HOLE, " ")] : [text]);

// A colour is named by what its cell shows, with and without what conflicting styles may hide, and by its hints: `gap`
// tells its only two names are such spellings. A name it holds without showing (`inert`) can only dispute the row.
const cellNames = (cell) => {
  const shown = [false, true].map((doubtful) => shownRuns(cell, doubtful, null, [""], true, HOLE).runs.join(" "));
  const hinted = newNames(hintTexts(cell));
  const names = newNames([...shown.flatMap(spellings), ...hinted]);
  const gap = names.length === 2 && newNames(spellings(shown[0])).length === 2;
  return { names, inert: newNames([writtenName(cell)], names), gap, hinted };
};

// Whether something a cell shows makes an amount with something it does not: the cell as written, without the amounts
// that stand whole in what is not rendered, still names an amount. It is read by its edges, with its hints, with those
// alone that hold a figure (a hint with none makes no amount whole) and with the hints in place of what they stand on,
// and by its words whole across the edges: with the hints, and with none for the amounts only such a word makes, so
// that no hint stands between a word and its number.
const mixedAmount = (cell) => {
  const [passed, hinted] = [false, true].map((hints) => passedOver(cell, true, false, hints));
  const read = (over, hints) => without(UNSHOWN_AMOUNTS, optionKey(writtenText(cell, over, true, true, hints)));
  const edges = [read(passed), read(passed, (hint) => FIGURE.test(hint)), read(hinted)];
  const words = [edges[0], without(CELL_AMOUNTS, read(passed, () => false))].map((text) => text.replace(WORD_JOINT, ""));
  return [...edges, ...words].some((text) => CELL_AMOUNTS.some((amount) => text.search(amount) >= 0));
};

const skuValues = (cell) => {
  const { runs, unclear } = shownRuns(cell);
  const shown = [runs, shownRuns(cell, false, null, [""], true).runs];
  // A cell that shows an amount beside its SKU, or digits of one, gives no SKU: where the code ends there is a guess.
  if (unclear || shown.some((read) => moneyLevel(clean(read.join(" ")), true) !== "card") || mixedAmount(cell)) return null;
  const values = [...new Set(runs.map((text) => text.replace(SKU_EDGES, "")).filter(Boolean))];
  // Beside a price sign the cell does not show, only one code with no part an amount could leave is a SKU.
  return values.every(oneCode) || skuLevel(cell) === "card" ? values : null;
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
    const { names, inert, gap, hinted } = colors.length === 1 ? cellNames(cells[colors[0]]) : { names: [], inert: [], gap: false, hinted: [] };
    const labelled = names.length > 0;
    if (!labelled && optionId === null && cells.every((cell) => !clean(shownText(cell, true)))) continue;
    if (optionId === undefined || (!labelled && optionId === null)) return null;
    const row = names.length > 1 ? { optionId, name: "", ambiguousNames: names } : { optionId, name: names[0] ?? "" };
    if (gap) row.gap = true;
    if (gap && hinted.length > 0) row.hintNames = hinted;
    if (inert.length > 0) row.inertNames = inert;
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
  const keys = [...new Set(names.map(optionKey))];
  const inert = (Array.isArray(row.inertNames) ? row.inertNames : []).map(optionKey).filter((key) => key && !keys.includes(key));
  const gap = row.gap === true && keys.length === 2;
  const hinted = (Array.isArray(row.hintNames) ? row.hintNames : []).map(optionKey);
  return { id: idOf(row.optionId), names, keys, inert, gap, hinted, sku: row.colorSku ?? null, review: row.skuReview === true };
};

const assign = (colors, rows) => {
  const listed = [...colors];
  const namesById = new Map();
  const claim = (id, key) => {
    if (id !== null && key) namesById.set(id, (namesById.get(id) ?? new Set()).add(key));
  };
  for (const color of listed) claim(color.optionId, color.key);
  // A name a cell holds without showing it disputes its row when it is the name of another colour of the card:
  // the name the options give the ID of the row is the row's own.
  const shownKeys = new Set([...listed.map((color) => color.key), ...rows.flatMap((row) => row.keys)]);
  const spellings = new Map();
  for (const row of rows) {
    const own = new Set(listed.flatMap((color) => (row.id !== null && color.optionId === row.id ? [color.key] : [])));
    // Of the two spellings of a name with a hidden gap, the ID of the one option that has one of them picks it
    // unless a hint of the row names the other.
    const picked = row.gap && own.size === 1 && row.keys.includes(sole(own)) && row.hinted.every((key) => key === sole(own));
    if (picked) row.keys = [sole(own)];
    row.rivals = row.inert.filter((key) => shownKeys.has(key) && !own.has(key));
    for (const key of [...row.keys, ...row.rivals]) claim(row.id, key);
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
    if (row.keys.length > 1 || row.rivals.length > 0) {
      [...row.keys, ...row.rivals].forEach((key) => disputedKeys.add(key));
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
