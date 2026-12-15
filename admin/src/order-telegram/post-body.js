"use strict";

const { REASON, REASON_LABEL } = require("./texts");

const REASON_ORDER = [REASON.clientRefused, REASON.supplierOut];

const keycap = (number) =>
  String(number)
    .split("")
    .map((digit) => `${digit}️⃣`)
    .join("");

const ITEM_BLOCK = new RegExp(
  "^( *)((?:\\d\\uFE0F\\u20E3)+) <b>Назва:</b> ([^\\n]*)\\n" +
    "( *)<b>Кількість:</b> (\\d+)\\n" +
    " *<b>Ціна:</b>[^\\n]*\\n" +
    " *<b>Знижка:</b>[^\\n]*",
  "gm",
);

const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

const escapeName = (name) =>
  String(name ?? "").replace(/[&<>]/g, (char) => HTML_ESCAPES[char]);

const AMOUNT_LINE = /💵 <b>Загальна сума:<\/b> (\d+) грн/g;
const DISCOUNTED_AMOUNT_LINE =
  /💵 <b>Загальна сума зі знижкою:<\/b> (\d+) грн/g;

const reasonLabels = (removed) =>
  REASON_ORDER.filter((reason) => removed?.[reason] > 0).map(
    (reason) => REASON_LABEL[reason],
  );

const patchBlock = (match, position, state) => {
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
    const note = [`було ${position.originalQuantity}`, ...labels].join(", ");
    const lines = match[0].split("\n");
    lines[1] = `${quantityIndent}<b>Кількість:</b> ${position.quantity} (${note})`;
    return lines.join("\n");
  }
  return match[0];
};

const patchAmount = (texts, pattern, label, current, original) => {
  let found = 0;
  const patched = texts.map((text) =>
    text.replace(pattern, (line) => {
      found += 1;
      const was = current === original ? "" : ` (було ${original})`;
      return `💵 <b>${label}</b> ${current} грн${was}`;
    }),
  );
  return found === 1 ? patched : null;
};

const patchPostTexts = (baseTexts, view) => {
  if (!view.changed) return baseTexts;
  const sums = [
    view.totals.amount,
    view.totals.amountWithDiscount,
    view.originalTotals.amount,
    view.originalTotals.amountWithDiscount,
  ];
  if (!sums.every(Number.isInteger)) return null;

  const state = { index: 0, failed: false };
  let texts = baseTexts.map((text) =>
    text.replace(ITEM_BLOCK, (...args) => {
      state.index += 1;
      const position = view.positions[state.index - 1];
      if (!position || position.position !== state.index) {
        state.failed = true;
        return args[0];
      }
      return patchBlock(args.slice(0, 6), position, state);
    }),
  );
  if (state.failed || state.index !== view.positions.length) return null;

  texts = patchAmount(
    texts,
    AMOUNT_LINE,
    "Загальна сума:",
    view.totals.amount,
    view.originalTotals.amount,
  );
  if (!texts) return null;
  return patchAmount(
    texts,
    DISCOUNTED_AMOUNT_LINE,
    "Загальна сума зі знижкою:",
    view.totals.amountWithDiscount,
    view.originalTotals.amountWithDiscount,
  );
};

const postMatchesItems = (baseTexts, items) => {
  const blocks = baseTexts.flatMap((text) => [...text.matchAll(ITEM_BLOCK)]);
  return (
    blocks.length === items.length &&
    blocks.every(([, , emoji, name, , quantity], index) => {
      const item = items[index];
      return (
        emoji === keycap(index + 1) &&
        name === escapeName(item?.name) &&
        Number(quantity) === Number(item?.quantity)
      );
    })
  );
};

module.exports = { patchPostTexts, postMatchesItems };
