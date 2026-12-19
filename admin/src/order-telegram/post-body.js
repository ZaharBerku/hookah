"use strict";

const { ACTION_LABELS, REASON, REASON_LABEL } = require("./texts");

const REASON_ORDER = [REASON.clientRefused, REASON.supplierOut];

const keycap = (number) =>
  String(number)
    .split("")
    .map((digit) => `${digit}️⃣`)
    .join("");

const ITEM_BLOCK = new RegExp(
  "^( *)((?:\\d\\uFE0F\\u20E3)+) <b>Назва:</b> ([^\\n]*)\\n" +
    "( *)<b>Кількість:</b> (\\d+)\\n" +
    " *<b>Ціна:</b> *([^\\n]+?) *грн[^\\n]*\\n" +
    " *<b>Знижка:</b> *([^\\n]+?) *%[^\\n]*",
  "gm",
);

const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

const escapeName = (name) =>
  String(name ?? "").replace(/[&<>]/g, (char) => HTML_ESCAPES[char]);

const AMOUNT_LINE = /💵 <b>Загальна сума:<\/b> (\d+) грн/g;
const DISCOUNTED_AMOUNT_LINE =
  /💵 <b>Загальна сума зі знижкою:<\/b> (\d+) грн/g;
const SUMMARY_START = /^ *<b>Промокод:<\/b>|^ *💵 <b>Загальна сума:<\/b>/m;
const TOTAL_LINE = /^ *💵 <b>Загальна сума(?: зі знижкою)?:<\/b> [^\n]+\n?/gm;
const ADDED_LABEL = `➕ ${ACTION_LABELS.added}`;

const reasonLabels = (removed) =>
  REASON_ORDER.filter((reason) => removed?.[reason] > 0).map(
    (reason) => REASON_LABEL[reason],
  );

const patchBlock = (match, position, state, annotations) => {
  const [, indent, emoji, name, quantityIndent, quantity] = match;
  if (
    emoji !== keycap(state.index) ||
    Number(quantity) !== position.originalQuantity
  ) {
    state.failed = true;
    return match[0];
  }
  const labels = reasonLabels(position.removed);
  if (position.quantity === 0) {
    const title = `${indent}${emoji} <s><b>Назва:</b> ${name}</s>`;
    return labels.length
      ? `${title}\n${quantityIndent}${labels.join(`\n${quantityIndent}`)}`
      : title;
  }
  if (position.quantity < position.originalQuantity) {
    const note = [...(annotations ? [`було ${position.originalQuantity}`] : []), ...labels].join(", ");
    const lines = match[0].split("\n");
    lines[1] = `${quantityIndent}<b>Кількість:</b> ${position.quantity}${note ? ` (${note})` : ""}`;
    return lines.join("\n");
  }
  return match[0];
};

const patchAmount = (texts, pattern, label, current, original, annotations) => {
  let found = 0;
  const patched = texts.map((text) =>
    text.replace(pattern, () => {
      found += 1;
      const was = annotations && current !== original ? ` (було ${original})` : "";
      return `💵 <b>${label}</b> ${current} грн${was}`;
    }),
  );
  return found === 1 ? patched : null;
};

const addedBlock = (position, annotations = true) => {
  const { originalQuantity, quantity, price, discount, removed } = position;
  const name = "<b>Назва:</b> " + escapeName(position.name).replace(/[\r\n]+/g, " ");
  const title = keycap(position.position) + " ";
  const labels = reasonLabels(removed);
  const quantityLine = (count) => "<b>Кількість:</b> " + count;
  const priceLines = "\n<b>Ціна:</b> " + price + " грн\n<b>Знижка:</b> " + discount + "%";
  const note = quantity < originalQuantity
    ? [...(annotations ? [`було ${originalQuantity}`] : []), ...labels].join(", ")
    : "";
  const text = quantity === 0
    ? [title + "<s>" + name + "</s> · " + ADDED_LABEL, ...labels].join("\n")
    : title + name + " · " + ADDED_LABEL + "\n" + quantityLine(quantity) + (note ? ` (${note})` : "") + priceLines;
  const longestNote = ["було " + originalQuantity, ...REASON_ORDER.map((reason) => REASON_LABEL[reason])].join(", ");
  // Keep the same continuation boundaries when added positions are removed or restored.
  const capacity = title.length + name.length + ADDED_LABEL.length +
    quantityLine(originalQuantity).length + longestNote.length + priceLines.length + 7;
  return { text, capacity };
};

const inlineAdditions = (texts, additions, annotations) => {
  if (!additions.length) return texts;
  const index = texts.findIndex((text) => SUMMARY_START.test(text));
  if (index === -1) return null;
  const split = texts[index].search(SUMMARY_START);
  const blocks = additions.map((position) => addedBlock(position, annotations).text);
  return texts.map((text, part) => part === index
    ? text.slice(0, split) + "\n" + blocks.join("\n\n") + "\n\n" + text.slice(split)
    : text);
};

const appendContinuations = (parts, blocks, { continuation, fits, existingParts }) => {
  let heading = continuation(parts.length);
  let text = heading;
  let reserved = 0;
  for (const block of blocks) {
    const separator = "\n\n";
    const next = () => text + separator + block.text;
    if (text !== heading && !fits(next(), parts.length, reserved + block.capacity - block.text.length)) {
      parts.push(text);
      heading = continuation(parts.length);
      text = heading;
      reserved = 0;
    }
    if (!fits(next(), parts.length)) return null;
    text = next();
    reserved += block.capacity - block.text.length;
  }
  if (text !== heading) parts.push(text);
  while (parts.length < existingParts) parts.push(continuation(parts.length));
  return parts;
};

const patchOriginals = (bases, originals, view, annotations) => {
  const state = { index: 0, failed: false };
  let texts = bases.map((text) =>
    text.replace(ITEM_BLOCK, (...args) => {
      state.index += 1;
      const position = originals[state.index - 1];
      if (!position || position.position !== state.index) {
        state.failed = true;
        return args[0];
      }
      return patchBlock(args.slice(0, 6), position, state, annotations);
    }),
  );
  if (state.failed || state.index !== originals.length) return null;

  texts = patchAmount(
    texts,
    AMOUNT_LINE,
    "Загальна сума:",
    view.totals.amount,
    view.originalTotals.amount,
    annotations,
  );
  if (!texts) return null;
  return patchAmount(
    texts,
    DISCOUNTED_AMOUNT_LINE,
    "Загальна сума зі знижкою:",
    view.totals.amountWithDiscount,
    view.originalTotals.amountWithDiscount,
    annotations,
  );
};

const patchPostTexts = (baseTexts, view, {
  continuation = () => "",
  fits = () => true,
} = {}) => {
  if (!view.changed) return baseTexts;
  const sums = [
    view.totals.amount,
    view.totals.amountWithDiscount,
    view.originalTotals.amount,
    view.originalTotals.amountWithDiscount,
  ];
  if (!sums.every(Number.isInteger)) return null;
  const originals = view.positions.filter((position) => !position.added);
  const additions = view.positions.filter((position) => position.added);
  const firstContinuation = baseTexts.indexOf("");
  const bases = firstContinuation === -1 ? baseTexts : baseTexts.slice(0, firstContinuation);
  const annotated = patchOriginals(bases, originals, view, true);
  if (!annotated) return null;
  const allFit = (texts) => texts && texts.every((text, index) => fits(text, index));

  if (firstContinuation === -1) {
    const inline = inlineAdditions(annotated, additions, true);
    if (allFit(inline)) return inline;
  }

  const compact = patchOriginals(bases, originals, view, false);
  if (firstContinuation === -1) {
    const inline = inlineAdditions(compact, additions, false);
    if (allFit(inline)) return inline;
  }
  let parts = annotated.map((text, index) => fits(text, index) ? text : compact[index]);
  const totals = [];
  if (!allFit(parts)) {
    parts = parts.map((text, index) => (fits(text, index) ? text : compact[index]).replace(TOTAL_LINE, (line) => {
      totals.push(line.trim());
      return "";
    }));
  }
  if (!allFit(parts)) return null;
  const blocks = additions.map((position) => addedBlock(position));
  if (totals.length) {
    const text = totals.join("\n");
    blocks.push({ text, capacity: text.length });
  }
  return appendContinuations(parts, blocks, {
    continuation, fits, existingParts: baseTexts.length,
  });
};

const postMatchesItems = (baseTexts, items) => {
  const blocks = baseTexts.flatMap((text) => [...text.matchAll(ITEM_BLOCK)]);
  const originals = items.filter((item) => item?.added !== true);
  return (
    blocks.length === originals.length &&
    blocks.every(([, , emoji, name, , quantity, price, discount], index) => {
      const item = originals[index];
      return (
        emoji === keycap(index + 1) &&
        name === escapeName(item?.name) &&
        Number(quantity) === Number(item?.quantity) &&
        Number(price) === Number(item?.price) &&
        Number(discount) === (Number(item?.discount) || 0)
      );
    })
  );
};

module.exports = { patchPostTexts, postMatchesItems };
