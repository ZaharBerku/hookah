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
const SUMMARY_START = /^ *<b>Промокод:<\/b>|^ *💵 <b>Загальна сума:<\/b>/m;
const ADDED_LABEL = "➕ додано";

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

const addedBlock = (position) => {
  const { originalQuantity, quantity, price, discount, removed } = position;
  const name = "<b>Назва:</b> " + escapeName(position.name).replace(/[\r\n]+/g, " ");
  const title = keycap(position.position) + " ";
  const labels = reasonLabels(removed);
  const quantityLine = (count) => "<b>Кількість:</b> " + count;
  const priceLines = "\n<b>Ціна:</b> " + price + " грн\n<b>Знижка:</b> " + discount + "%";
  const note = quantity < originalQuantity
    ? " (" + ["було " + originalQuantity, ...labels].join(", ") + ")"
    : "";
  const text = quantity === 0
    ? [title + "<s>" + name + "</s> · " + ADDED_LABEL, ...labels].join("\n")
    : title + name + " · " + ADDED_LABEL + "\n" + quantityLine(quantity) + note + priceLines;
  const longestNote = ["було " + originalQuantity, ...REASON_ORDER.map((reason) => REASON_LABEL[reason])].join(", ");
  // Keep the same continuation boundaries when added positions are removed or restored.
  const capacity = title.length + name.length + ADDED_LABEL.length +
    quantityLine(originalQuantity).length + longestNote.length + priceLines.length + 7;
  return { text, capacity };
};

const includeAdditions = (texts, additions, { continuation, fits }) => {
  if (!additions.length) return texts;
  const blocks = additions.map(addedBlock);
  const index = texts.findIndex((text) => SUMMARY_START.test(text));
  if (index === -1) return null;
  const split = texts[index].search(SUMMARY_START);
  const inline = texts[index].slice(0, split) +
    blocks.map(({ text }) => "\n" + text).join("\n") + "\n\n" + texts[index].slice(split);
  const firstContinuation = texts.indexOf("");
  if (firstContinuation === -1 && fits(inline.length, index)) {
    texts[index] = inline;
    return texts;
  }

  const parts = firstContinuation === -1 ? texts : texts.slice(0, firstContinuation);
  let text = continuation;
  let length = continuation.length;
  for (const block of blocks) {
    const size = block.capacity + 2;
    if (length > continuation.length && !fits(length + size, parts.length)) {
      parts.push(text);
      text = continuation;
      length = continuation.length;
    }
    text += "\n\n" + block.text;
    length += size;
  }
  parts.push(text);
  return parts;
};

const patchPostTexts = (baseTexts, view, options = {}) => {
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

  const state = { index: 0, failed: false };
  let texts = baseTexts.map((text) =>
    text.replace(ITEM_BLOCK, (...args) => {
      state.index += 1;
      const position = originals[state.index - 1];
      if (!position || position.position !== state.index) {
        state.failed = true;
        return args[0];
      }
      return patchBlock(args.slice(0, 6), position, state);
    }),
  );
  if (state.failed || state.index !== originals.length) return null;

  texts = patchAmount(
    texts,
    AMOUNT_LINE,
    "Загальна сума:",
    view.totals.amount,
    view.originalTotals.amount,
  );
  if (!texts) return null;
  texts = patchAmount(
    texts,
    DISCOUNTED_AMOUNT_LINE,
    "Загальна сума зі знижкою:",
    view.totals.amountWithDiscount,
    view.originalTotals.amountWithDiscount,
  );
  return texts && includeAdditions(texts, additions, {
    continuation: options.continuation ?? "",
    fits: options.fits ?? (() => true),
  });
};

const postMatchesItems = (baseTexts, items) => {
  const blocks = baseTexts.flatMap((text) => [...text.matchAll(ITEM_BLOCK)]);
  const originals = items.filter((item) => item?.added !== true);
  return (
    blocks.length === originals.length &&
    blocks.every(([, , emoji, name, , quantity], index) => {
      const item = originals[index];
      return (
        emoji === keycap(index + 1) &&
        name === escapeName(item?.name) &&
        Number(quantity) === Number(item?.quantity)
      );
    })
  );
};

module.exports = { patchPostTexts, postMatchesItems };
