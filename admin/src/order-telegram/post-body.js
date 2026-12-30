"use strict";

const { lineAmountsKop, packingKopOf } = require("../api/order/utils/order-amounts");
const { PRICE_LABELS } = require("../api/order/utils/order-uk");
const { ACTION_LABELS, AMOUNT_LINE, DISCOUNTED_AMOUNT_LINE, ITEM_LABELS, REASON, REASON_LABEL } = require("./texts");
const { escapeName, exactAmount, formatAmount, keycap, MONEY_VALUE, samePricing, TOTAL_VALUE } = require("./post-display");

const REASON_ORDER = [REASON.clientRefused, REASON.supplierOut];

const ITEM_BLOCK = new RegExp(
  "^( *)((?:\\d\\uFE0F\\u20E3)+) <b>Назва:</b> ([^\\n]*)\\n" +
    "( *)<b>Кількість:</b> (\\d+)\\n" +
    " *<b>Ціна:</b> *([^\\n]+?) *грн[^\\n]*\\n" +
    " *<b>Знижка:</b> *([^\\n]+?) *%[^\\n]*",
  "gm",
);

const printedDecimal = (value) => /^\d+(?:\.\d+)?$/.test(value) ||
  (/^\d(?:\.\d+)?e-\d+$/.test(value) && String(Number(value)) === value);

const SUMMARY_START = /^ *<b>Промокод:<\/b>|^ *💵 <b>Загальна сума:<\/b>/m;
const TOTAL_LINE = /^ *💵 <b>Загальна сума(?: зі знижкою)?:<\/b> [^\n]+\n?/gm;
const ADDED_LABEL = `➕ ${ACTION_LABELS.added}`;

const reasonLabels = (removed) =>
  REASON_ORDER.filter((reason) => removed?.[reason] > 0).map(
    (reason) => REASON_LABEL[reason],
  );

const lineTotal = (position) => formatAmount(lineAmountsKop(position).totalKop / 100);

const patchBlock = (block, position, annotations) => {
  if (!position.salePricing && position.quantity === position.originalQuantity) return block;
  const rows = block.split("\n");
  const quantityIndex = rows.length - 3;
  const quantity = rows[quantityIndex];
  const labels = reasonLabels(position.removed);
  if (position.quantity === 0) {
    const name = rows.slice(0, quantityIndex).join("\n");
    const marker = keycap(position.position) + " ";
    const split = name.indexOf(marker) + marker.length;
    const title = name.slice(0, split) + "<s>" + name.slice(split) + "</s>";
    const quantityIndent = quantity.slice(0, quantity.length - quantity.trimStart().length);
    return labels.length
      ? `${title}\n${quantityIndent}${labels.join(`\n${quantityIndent}`)}`
      : title;
  }
  if (position.salePricing) {
    rows[quantityIndex + 1] = rows[quantityIndex + 1].replace(MONEY_VALUE, (text, value) =>
      text.replace(value, formatAmount(position.salePricing.unitKop / 100)));
    rows[quantityIndex + 2] = rows[quantityIndex + 2].replace(/ [\d.]+%/, " " + position.discount + "%")
      .replace(MONEY_VALUE, (text, value) => text.replace(value, lineTotal(position)));
  }
  if (position.quantity < position.originalQuantity) {
    const note = [...(annotations ? [`було ${position.originalQuantity}`] : []), ...labels].join(", ");
    const prefix = quantity.slice(0, quantity.lastIndexOf(" ") + 1);
    rows[quantityIndex] = prefix + position.quantity + (note ? ` (${note})` : "");
    if (!position.salePricing && position.promoPricing?.status === "cost") {
      rows[quantityIndex + 2] = rows[quantityIndex + 2].replace(MONEY_VALUE, (text, value) =>
        text.replace(value, lineTotal(position)));
    }
  }
  return rows.join("\n");
};

const patchAmount = (texts, pattern, current, original, annotations) => {
  let found = 0;
  const patched = texts.map((text) =>
    text.replace(pattern, (amount, value) => {
      found += 1;
      const was = annotations && current !== original ? ` (${PRICE_LABELS.before} ${formatAmount(original)})` : "";
      return amount.replace(value, formatAmount(current)) + was;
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
  const cost = position.salePricing || position.promoPricing?.status === "cost";
  const subtotal = cost ? lineTotal(position) : "";
  const detail = cost
    ? `<b>${PRICE_LABELS.total}:</b> ${subtotal} ${PRICE_LABELS.currency}`
    : `<b>${PRICE_LABELS.discount}:</b> ${discount}%`;
  const priceLines = `\n<b>${PRICE_LABELS.price}:</b> ${position.salePricing ? formatAmount(position.salePricing.unitKop / 100) : price} ${PRICE_LABELS.currency}\n${detail}`;
  const note = quantity < originalQuantity
    ? [...(annotations ? [`було ${originalQuantity}`] : []), ...labels].join(", ")
    : "";
  const text = quantity === 0
    ? [title + "<s>" + name + "</s> · " + ADDED_LABEL, ...labels].join("\n")
    : title + name + " · " + ADDED_LABEL + "\n" + quantityLine(quantity) + (note ? ` (${note})` : "") + priceLines;
  const longestNote = ["було " + originalQuantity, ...REASON_ORDER.map((reason) => REASON_LABEL[reason])].join(", ");
  // Keep the same continuation boundaries when added positions are removed or restored.
  const totalReserve = cost
    ? (lineAmountsKop({ ...position, quantity: originalQuantity }).totalKop / 100).toFixed(2).length - subtotal.length
    : 0;
  const capacity = title.length + name.length + ADDED_LABEL.length +
    quantityLine(originalQuantity).length + longestNote.length + priceLines.length + totalReserve + 7;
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
    text.replace(ITEM_BLOCK, (block, indent, emoji, name, spaces, quantity) => {
      state.index += 1;
      const position = originals[state.index - 1];
      if (position?.position !== state.index || emoji !== keycap(state.index) ||
          Number(quantity) !== position.originalQuantity) {
        state.failed = true;
        return block;
      }
      return patchBlock(block, position, annotations);
    }),
  );
  if (state.failed || state.index !== originals.length) return null;

  texts = patchAmount(
    texts,
    AMOUNT_LINE,
    view.totals.amount,
    view.originalTotals.amount,
    annotations,
  );
  if (!texts) return null;
  return patchAmount(
    texts,
    DISCOUNTED_AMOUNT_LINE,
    view.totals.amountWithDiscount,
    view.originalTotals.amountWithDiscount,
    annotations,
  );
};

const patchDisplayPart = (part, view, annotations, additions = [], moveTotals) => {
  const rows = [...part.rows];
  for (const { position, titleLine, quantityLine } of part.items) {
    const end = quantityLine + 3;
    const block = rows.slice(titleLine, end).join("\n");
    rows[titleLine] = patchBlock(block, view.positions[position - 1], annotations);
    rows.fill(null, titleLine + 1, end);
  }
  if (part.summary) {
    const { startLine, totalsLine } = part.summary;
    if (additions.length) {
      const blocks = additions.map((item) => addedBlock(item, annotations).text);
      rows[startLine] = "\n" + blocks.join("\n\n") + "\n\n" + rows[startLine];
    }
    const costMode = part.summary.packingKop !== undefined;
    const pending = view.positions.some((item) => item.packingPending);
    if (costMode && view.positions.some((item) => item.salePricing)) {
      const labels = PRICE_LABELS;
      const rename = (index, from, to) => {
        rows[index] = rows[index].replace("<b>" + from + ":</b>", "<b>" + to + ":</b>");
      };
      rename(totalsLine - 1, pending ? labels.packing : labels.pendingPacking, pending ? labels.pendingPacking : labels.packing);
      const total = view.cancelled ? pending ? labels.goods : labels.agreed : pending ? labels.reservedGoods : labels.payable;
      rename(totalsLine + 1, labels.payable, total);
      rename(totalsLine + 1, labels.reservedGoods, total);
    }
    const update = (index, current, original) => {
      const pattern = costMode ? MONEY_VALUE : TOTAL_VALUE;
      const [line] = patchAmount([rows[index]], pattern, current, original, annotations);
      if (moveTotals) moveTotals.push(line.trim());
      rows[index] = moveTotals ? null : line;
    };
    if (view.cancelled && pending) rows[totalsLine - 1] = null;
    else if (costMode) update(totalsLine - 1, packingKopOf(view.positions) / 100, part.summary.packingKop / 100);
    update(totalsLine, view.totals.amount, view.originalTotals.amount);
    update(totalsLine + 1, view.totals.amountWithDiscount, view.originalTotals.amountWithDiscount);
  }
  return rows.filter((row) => row !== null).join("\n");
};

const patchPostTexts = (baseTexts, view, {
  display,
  continuation = () => "",
  fits = () => true,
} = {}) => {
  if (display === null) return null;
  if (!view.changed) return baseTexts;
  const sums = [
    view.totals.amount,
    view.totals.amountWithDiscount,
    view.originalTotals.amount,
    view.originalTotals.amountWithDiscount,
  ];
  const costMode = view.positions.some((position) => position.promoPricing !== undefined || position.salePricing !== undefined);
  if ((costMode && !display) || !sums.every(costMode ? exactAmount : Number.isInteger)) return null;
  const originals = view.positions.filter((position) => !position.added);
  const current = view.positions.map((position) => position.currentPricing ? { ...position, ...position.currentPricing } : position);
  const additions = current.filter((position) => position.added);
  const firstContinuation = baseTexts.indexOf("");
  const bases = firstContinuation === -1 ? baseTexts : baseTexts.slice(0, firstContinuation);
  if (display && (display.parts.length !== bases.length || display.lines.length !== originals.length ||
      display.lines.some((line, i) => {
        const position = view.positions[i];
        return position.position !== line.position || position.originalQuantity !== line.quantity ||
          position.name !== line.name || !samePricing(position, line);
      }))) return null;

  view = { ...view, positions: current };
  const render = (annotations) => display
    ? display.parts.map((part) => patchDisplayPart(part, view, annotations))
    : patchOriginals(bases, originals, view, annotations);
  const withAdditions = (texts, annotations) => {
    if (!display || !additions.length) return inlineAdditions(texts, additions, annotations);
    const last = patchDisplayPart(display.parts.at(-1), view, annotations, additions);
    return [...texts.slice(0, -1), last];
  };
  const annotated = render(true);
  if (!annotated) return null;
  const allFit = (texts) => texts && texts.every((text, index) => fits(text, index));

  if (firstContinuation === -1) {
    const inline = withAdditions(annotated, true);
    if (allFit(inline)) return inline;
  }

  const compact = render(false);
  if (firstContinuation === -1) {
    const inline = withAdditions(compact, false);
    if (allFit(inline)) return inline;
  }
  let parts = annotated.map((text, index) => fits(text, index) ? text : compact[index]);
  const totals = [];
  if (!allFit(parts) && display) {
    parts[parts.length - 1] = patchDisplayPart(display.parts.at(-1), view, false, [], totals);
  } else if (!allFit(parts)) {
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
  if (items.some((item) => item?.promoPricing !== undefined)) return false;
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

const readTextLine = ([, , emoji, name, , quantity, price, discount], index) => {
  const line = { name, quantity: Number(quantity), price: Number(price), discount: Number(discount) };
  const valid = emoji === keycap(index + 1) && name.trim() !== "" &&
    Number.isSafeInteger(line.quantity) && line.quantity > 0 &&
    printedDecimal(price) && line.price <= Number.MAX_SAFE_INTEGER &&
    printedDecimal(discount) && line.discount <= 100;
  return valid ? line : null;
};

/** The lines and totals a copy without display data shows, null when they do not make up a whole order. */
const readTextDisplay = (baseTexts) => {
  const text = baseTexts.join("\n");
  const lines = [...text.matchAll(ITEM_BLOCK)].map(readTextLine);
  const [amounts, discounted] = [AMOUNT_LINE, DISCOUNTED_AMOUNT_LINE].map((pattern) => [...text.matchAll(pattern)]);
  // A line the pattern does not match can be free of charge, then the totals do not show that it is missing.
  const whole = lines.length > 0 && !lines.includes(null) &&
    ITEM_LABELS.every((label) => text.split(label).length === lines.length + 1) &&
    amounts.length === 1 && discounted.length === 1;
  if (!whole) return null;
  const totals = [Number(amounts[0][1]), Number(discounted[0][1])];
  return totals.every(exactAmount) ? { lines, totals } : null;
};

module.exports = { patchPostTexts, postMatchesItems, readTextDisplay };
