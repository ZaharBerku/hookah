"use strict";

const T = require("./translations.uk.json");

const OWN = "own";
const INDENT = "   ";
const SEP = T.common.separator;
const BREAKS = /[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const KYIV = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Kyiv",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const fill = (template, values = {}) =>
  template.replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(values, key) ? String(values[key]) : match));

const labelOf = (table, code) =>
  typeof code === "string" && Object.hasOwn(table, code) ? table[code] : fill(T.common.check, { code: code ?? "?" });

const oneLine = (value) => (typeof value === "string" ? value.replace(BREAKS, " ").trim() || null : null);

// A dealer's code, a model or a colour SKU, keeps its own plain spaces: only a break inside it becomes one space.
const codeLine = (value) =>
  typeof value === "string" ? value.replace(BREAKS, (run) => (/^ +$/.test(run) ? run : " ")).trim() || null : null;

const joined = (parts, separator = SEP) => parts.filter(Boolean).join(separator);

// A dealer gets the lines assigned to it and nothing else: name, model, colour, verified colour SKU, quantity, link.
const blockItem = (row) => {
  const offer = row.offer ?? {};
  return {
    name: oneLine(row.name),
    model: codeLine(offer.model),
    color: oneLine(offer.option),
    sku: offer.skuStatus === "verified" ? codeLine(offer.colorSku) : null,
    quantity: row.quantity,
    url: oneLine(offer.url),
  };
};

const blockLine = (source, item) =>
  joined(
    [
      item.name,
      item.model && fill(T.block.model[source] ?? T.block.model.other, { value: item.model }),
      item.color,
      item.sku && item.sku !== item.model && fill(T.block.sku, { value: item.sku }),
      fill(T.block.quantity, { value: item.quantity }),
      item.url,
    ],
    T.block.separator
  );

const buildDealerBlocks = (plan) =>
  (plan?.lists ?? [])
    .filter((list) => typeof list.source === "string" && list.source !== OWN)
    .map((list) => {
      const items = list.rows.map(blockItem);
      return { source: list.source, items, text: items.map((item) => blockLine(list.source, item)).join("\n") };
    });

const uah = (kop) => {
  if (kop === null || kop === undefined) return T.common.unknown;
  const digits = String(Math.abs(kop)).padStart(3, "0");
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, " ");
  const cents = digits.slice(-2);
  return fill(T.common.money, { value: `${kop < 0 ? "−" : ""}${whole}${cents === "00" ? "" : `,${cents}`}` });
};

const percent = (value) => `${String(value).replace(".", ",")}%`;

const when = (iso) => {
  const time = typeof iso === "string" ? Date.parse(iso) : Number.NaN;
  if (Number.isNaN(time)) return T.common.unknown;
  return fill(T.common.date, Object.fromEntries(KYIV.formatToParts(new Date(time)).map(({ type, value }) => [type, value])));
};

const plural = (forms, n) => {
  const [ones, tens] = [n % 10, n % 100];
  const form = ones === 1 && tens !== 11 ? 0 : ones >= 2 && ones <= 4 && (tens < 12 || tens > 14) ? 1 : 2;
  return fill(forms[form], { n });
};

const sourceLabel = (source) => (Object.hasOwn(T.source, source ?? "") ? T.source[source] : T.source.unknown);
const reasonLabel = (code) => (code ? labelOf(T.reason, code) : T.common.unknown);
// Said in full by the line it belongs to, so it is not repeated as a warning of its own.
const SAID_IN_PLACE = new Set(["site-price-reference", "undated-confirmations"]);
const warningLabels = (codes) => codes.filter((code) => !SAID_IN_PLACE.has(code)).map((code) => labelOf(T.warning, code));
const skuText = (internalSku) => (internalSku === null ? "" : fill(T.plan.internalSku, { value: internalSku }));

const articleParts = (card) => [
  card.model && fill(T.offer.model[card.source] ?? T.offer.model.other, { value: card.model }),
  card.option && fill(T.offer.option, { value: card.option }),
  card.colorSku && fill(T.offer.colorSku, { value: card.colorSku }),
];

const checkParts = (card) => [
  card.priceCheckedAt && fill(T.offer.priceCheckedAt, { at: when(card.priceCheckedAt) }),
  card.checkedAt && fill(T.offer.checkedAt, { at: when(card.checkedAt) }),
  card.tableCheckedAt && fill(T.offer.tableCheckedAt, { at: when(card.tableCheckedAt) }),
];

// A total out of range hides a known unit price behind an unknown quality.
const isRangeHidden = (offer) => offer.quality === "unknown" && offer.reason === "amount-out-of-range" && offer.unitCostKop !== null;

// The kind of estimate a unit price is; behind a total out of range the facts of the price name it.
const estimateOf = (offer) => {
  if (offer.quality === "estimated") return offer.reason ?? "";
  if (!isRangeHidden(offer) || offer.source === OWN) return null;
  if (offer.keepCost) return "accounting-estimate";
  return offer.priceScope === "card" ? "card-price" : null;
};

// How the price was taken is said next to every price: confirmed, an estimate of a named kind, or unknown.
// A known unit price is shown even when its total is out of range, and the missing total is then named.
const priceParts = (offer) => {
  const unit = { unit: uah(offer.unitCostKop) };
  const hidden = isRangeHidden(offer);
  const known = offer.unitCostKop !== null && (offer.quality !== "unknown" || hidden);
  const estimate = estimateOf(offer);
  const price = () => {
    if (!known) return fill(T.offer.priceUnknown, { reason: reasonLabel(offer.reason) });
    if (offer.source === OWN) return fill(T.offer.priceOwn, unit);
    if (offer.keepCost) return fill(T.offer.priceAccounting, unit);
    if (offer.quality === "confirmed" || (hidden && estimate === null)) return fill(T.offer.priceConfirmed, unit);
    if (estimate === "card-price") return fill(T.offer.priceCard, unit);
    return fill(T.offer.priceEstimated, { ...unit, reason: reasonLabel(estimate || offer.reason) });
  };
  return [
    price(),
    hidden && fill(T.offer.totalUnknown, { reason: reasonLabel(offer.reason) }),
    offer.referenceKind === "site-price" && fill(T.offer.sitePrice, { value: uah(offer.referencePriceKop) }),
    offer.referenceKind === "previous-price" && fill(T.offer.previousPrice, { value: uah(offer.referencePriceKop) }),
  ];
};

const compactOffer = (offer) =>
  joined([
    sourceLabel(offer.source),
    ...articleParts(offer),
    ...priceParts(offer),
    ...checkParts(offer),
    ...warningLabels(offer.warnings),
    offer.url ?? T.offer.noUrl,
  ]);

const namedText = (entry) => {
  const product = entry.product && fill(T.offer.product, { name: entry.product.name ?? T.common.unknown, sku: skuText(entry.product.internalSku) });
  return [product, ...(entry.matchedBy ?? []).map((key) => T.offer.matchedBy[key])];
};

// The price of a card shared by its colours is an estimate in a reference too; a kept-cost site price is named apart.
const referencePrice = (offer) => {
  if (offer.priceKop !== null && offer.priceScope === "card" && !offer.keepCost) return fill(T.offer.priceCard, { unit: uah(offer.priceKop) });
  if (offer.priceKop !== null) return fill(T.offer.referencePrice, { value: uah(offer.priceKop) });
  if (offer.previousPriceKop !== null) return fill(T.offer.referencePrevious, { value: uah(offer.previousPriceKop) });
  return T.offer.referenceUnknown;
};

const referenceText = (offer) =>
  joined([
    sourceLabel(offer.source),
    ...namedText(offer),
    ...articleParts(offer),
    referencePrice(offer),
    offer.keepCost && T.offer.siteOnly,
    offer.reason && reasonLabel(offer.reason),
    ...checkParts(offer),
    ...warningLabels(offer.warnings),
    offer.url ?? T.offer.noUrl,
  ]);

const candidateText = (candidate) =>
  joined([
    sourceLabel(candidate.source),
    ...namedText(candidate),
    candidate.option && fill(T.offer.option, { value: candidate.option }),
    candidate.reason ? reasonLabel(candidate.reason) : T.offer.usable,
    candidate.detail && reasonLabel(candidate.detail),
    ...warningLabels(candidate.warnings),
    candidate.url ?? T.offer.noUrl,
  ]);

const sumText = (kop, detail) => {
  if (kop !== null) return detail?.quality === "estimated" ? fill(T.summary.estimated, { value: uah(kop) }) : uah(kop);
  return detail?.knownKop ? fill(T.summary.partlyKnown, { value: uah(detail.knownKop) }) : T.common.unknown;
};

const withShare = (text, share) => (share === null ? text : `${text} (${percent(share)})`);

// The known part of a margin leaves out the rows with no cost, so an unknown margin shows no part at all.
const marginText = (kop, share, detail) => (kop === null ? T.common.unknown : withShare(sumText(kop, detail), share));

// An amount of one row rests on the price of its offer: an estimated price makes it an estimate of the same kind.
const rowAmount = (kop, offer, share = null) => {
  if (kop === null) return T.common.unknown;
  const estimate = estimateOf(offer);
  if (estimate === null) return withShare(uah(kop), share);
  const named = Object.hasOwn(T.reason, estimate);
  const text = named ? fill(T.plan.estimatedBy, { value: uah(kop), reason: T.reason[estimate] }) : fill(T.summary.estimated, { value: uah(kop) });
  return withShare(text, share);
};

// `buyerPackingKop` is named in the sums of a plan it is counted in.
const sumsLine = (totals, buyerPackingKop = 0) =>
  joined([
    fill(T.summary.revenue, { value: sumText(totals.revenueKop, totals.details.revenueKop) }),
    fill(T.summary.purchase, { value: sumText(totals.purchaseKop, totals.details.purchaseKop) }),
    fill(T.summary.cost, { value: sumText(totals.costKop, totals.details.costKop) }),
    fill(T.summary.margin, { value: marginText(totals.marginKop, totals.marginPercent, totals.details.marginKop) }),
    totals.details.packingKop && fill(T.summary.packing, { value: sumText(totals.packingKop, totals.details.packingKop) }),
    buyerPackingKop > 0 && fill(T.summary.buyerPacking, { value: uah(buyerPackingKop) }),
    totals.details.afterPackingKop && fill(T.summary.afterPacking, { value: marginText(totals.afterPackingKop, null, totals.details.afterPackingKop) }),
    totals.uncoveredRevenueKop > 0 && fill(T.summary.uncovered, { value: uah(totals.uncoveredRevenueKop) }),
  ]);

const missingLine = (totals) => {
  const reasons = Object.values(totals.details).flatMap((detail) => detail.missing.map((entry) => reasonLabel(entry.reason)));
  return reasons.length > 0 ? fill(T.summary.clarify, { reasons: [...new Set(reasons)].join("; ") }) : null;
};

const dispatchesText = (plan) => plural(T.plural.dispatches, plan.dispatches);

const summaryLines = (label, plan, buyerPackingKop) => [
  fill(T.summary.line, { label, dispatches: dispatchesText(plan), sources: plan.lists.map((list) => sourceLabel(list.source)).join(", ") }),
  sumsLine(plan.totals, plan.partial ? 0 : buyerPackingKop),
  missingLine(plan.totals),
  plan.partial && T.summary.partial,
  plan.partial && buyerPackingKop > 0 && fill(T.summary.buyerPackingApart, { value: uah(buyerPackingKop) }),
];

const packingChange = (deltaKop) => {
  if (deltaKop === null) return T.comparison.packingUnknown;
  if (deltaKop === 0) return T.comparison.packingSame;
  return fill(deltaKop < 0 ? T.comparison.packingMore : T.comparison.packingLess, { value: uah(Math.abs(deltaKop)) });
};

const goodsChange = (deltaKop) => {
  if (deltaKop === null) return T.common.unknown;
  if (deltaKop === 0) return T.comparison.goodsSame;
  return fill(deltaKop > 0 ? T.comparison.goodsLess : T.comparison.goodsMore, { value: uah(Math.abs(deltaKop)) });
};

// Only a positive saving confirmed for goods and packing together lets the second variant be called cheaper.
const isProvenCheaper = (comparison) =>
  comparison?.basis === "goodsAndPacking" && comparison.quality === "confirmed" && comparison.savingsKop > 0;

// A saving is promised only when it is positive and confirmed; an estimate, a part and a loss are called that.
const comparisonLine = ({ primary, alternative, comparison }) => {
  if (!comparison) return null;
  const { goodsDeltaKop, packingDeltaKop, savingsKop } = comparison;
  const estimated = comparison.quality !== "confirmed";
  const named = comparison.reasons.filter((code) => code !== "split-loses-after-packing").map(reasonLabel);
  const values = {
    dispatches: alternative ? dispatchesText(alternative) : "",
    primaryDispatches: dispatchesText(primary),
    goods: uah(goodsDeltaKop === null ? null : Math.abs(goodsDeltaKop)),
    goodsChange: goodsChange(goodsDeltaKop),
    packing: uah(packingDeltaKop === null ? null : Math.abs(packingDeltaKop)),
    packingChange: packingChange(packingDeltaKop),
    savings: uah(savingsKop === null ? null : Math.abs(savingsKop)),
    reasons: named.length > 0 ? ` (${named.join("; ")})` : "",
  };
  if (!alternative) {
    const loses = savingsKop !== null && savingsKop < 0 && goodsDeltaKop !== null && packingDeltaKop !== null;
    if (!loses) return T.comparison.none;
    return fill(estimated ? T.comparison.losesEstimated : T.comparison.loses, values);
  }
  if (savingsKop !== null) {
    if (savingsKop <= 0) return T.comparison.none;
    return fill(estimated ? T.comparison.estimated : T.comparison.confirmed, values);
  }
  if (comparison.basis === "goodsOnly" && goodsDeltaKop !== null) {
    return fill(estimated ? T.comparison.goodsOnlyEstimated : T.comparison.goodsOnly, values);
  }
  if (comparison.basis === "partial" && goodsDeltaKop !== null) return fill(T.comparison.partial, values);
  return fill(T.comparison.unavailable, values);
};

const indent = (lines, prefix = INDENT) => lines.filter(Boolean).map((line) => `${prefix}${line}`);

const positionsText = (positions) => fill(T.plan.positions[positions.length === 1 ? 0 : 1], { list: positions.join(", ") });

const stockText = (stock) =>
  stock &&
  joined([
    stock.available === null ? T.plan.stockUnknown : fill(T.plan.stock, { available: stock.available }),
    stock.reserved && T.plan.stockReserved,
  ]);

const rowLines = (row, index) => {
  const { offer } = row;
  const skus = [...new Set(row.lines.map((line) => line.internalSku).filter((sku) => sku !== null))];
  const perLine = row.lines.length > 1
    ? row.lines.map((line) =>
        fill(T.plan.lineSums, {
          position: line.position,
          quantity: line.quantity,
          revenue: uah(line.revenueKop),
          cost: rowAmount(line.costKop, offer),
          margin: rowAmount(line.marginKop, offer, line.marginPercent),
        })
      )
    : [];
  return [
    fill(T.plan.row, {
      index: index + 1,
      name: row.name ?? T.common.unknown,
      quantity: row.quantity,
      positions: positionsText(row.lines.map((line) => line.position)),
      sku: skus.length > 0 ? skuText(skus.join(", ")) : "",
    }),
    ...indent([
      joined(articleParts(offer)),
      joined([...priceParts(offer), offer.costKop !== null && fill(T.offer.total, { value: uah(offer.costKop) }), ...checkParts(offer)]),
      fill(T.plan.rowSums, { revenue: uah(row.revenueKop), margin: rowAmount(row.marginKop, offer, row.marginPercent) }),
      ...perLine,
      stockText(row.stock),
      offer.url,
      ...warningLabels([...row.warnings, ...offer.warnings]).map((label) => fill(T.plan.warning, { label })),
      row.backupOffer && fill(T.plan.backup, { offer: compactOffer(row.backupOffer) }),
      ...row.referenceOffers.map((reference) => fill(T.plan.reference, { offer: referenceText(reference) })),
      ...row.rejected.map((candidate) => fill(T.plan.rejected, { candidate: candidateText(candidate) })),
    ]),
  ];
};

const demandLine = (list) => {
  const entries = list.demand
    .filter((entry) => entry.warnings.length > 0)
    .map((entry) =>
      joined([
        fill(T.plan.demandEntry, { article: joined(articleParts({ ...entry, source: list.source })) || positionsText(entry.positions), quantity: entry.quantity }),
        ...warningLabels(entry.warnings),
      ], T.plan.demandSeparator)
    );
  return entries.length > 0 ? fill(T.plan.demand, { source: sourceLabel(list.source), entries: entries.join("; ") }) : null;
};

const packingText = ({ amountKop, origin }) =>
  amountKop === null || !Object.hasOwn(T.packingOrigin, origin ?? "")
    ? T.packingOrigin.unknown
    : fill(T.packingOrigin[origin], { value: uah(amountKop) });

const listLines = (list) => [
  fill(T.plan.list, { source: sourceLabel(list.source), packing: packingText(list.packing) }),
  ...list.rows.flatMap(rowLines),
  fill(T.plan.listTotals, { source: sourceLabel(list.source), sums: sumsLine(list.totals) }),
  demandLine(list),
];

const planLines = (plan, title, copyLabel) => [
  "",
  title,
  ...plan.lists.flatMap(listLines),
  ...plan.dealerBlocks.flatMap((block) => ["", fill(T.plan.copyTitle, { source: sourceLabel(block.source), plan: copyLabel }), block.text]),
];

const manualLines = (manual) => {
  if (manual.length === 0) return [];
  const entry = (line) => [
    `- ${fill(T.manual.line, {
      position: line.position,
      name: line.name ?? T.common.unknown,
      quantity: line.quantity,
      sku: skuText(line.internalSku),
      revenue: line.revenueKop === null ? "" : fill(T.manual.revenue, { value: uah(line.revenueKop) }),
    })}`,
    ...indent(
      [
        fill(labelOf(T.manualReason, line.reason), { until: when(line.until) }),
        ...line.candidates.map((candidate) => fill(T.manual.candidate, { candidate: candidateText(candidate) })),
        ...line.referenceOffers.map((reference) => fill(T.manual.reference, { offer: referenceText(reference) })),
      ],
      "  "
    ),
  ];
  return ["", T.manual.title, ...manual.flatMap(entry)];
};

const orderLines = (draft) => {
  const header = joined([
    fill(T.order.title, { id: draft.orderId }),
    draft.status,
    draft.statusChangedAt && fill(T.order.statusChanged, { at: when(draft.statusChangedAt) }),
  ]);
  const reason = draft.reason ? labelOf(T.orderReason, draft.reason) : T.common.unknown;
  if (draft.disposition === "skip") return [header, fill(T.order.skip, { reason })];
  if (draft.disposition !== "draft") {
    const composition = draft.manual.map(
      (line) =>
        `- ${fill(T.order.compositionLine, {
          position: line.position,
          name: line.name ?? T.common.unknown,
          quantity: line.quantity,
          sku: skuText(line.internalSku),
        })}`
    );
    return [header, fill(T.order.review, { reason }), ...(composition.length > 0 ? [T.order.composition, ...composition] : [])];
  }
  const notices = [
    ...draft.warnings.map((code) => labelOf(T.orderNotice, code)),
    draft.buyerPackingKop > 0 && fill(T.order.buyerPacking, { value: uah(draft.buyerPackingKop) }),
  ];
  if (!draft.primary) return [header, ...notices, T.order.nothing, ...manualLines(draft.manual)];
  const split = isProvenCheaper(draft.comparison) ? T.split.cheaper : T.split.neutral;
  return [
    header,
    ...notices,
    "",
    T.summary.title,
    ...summaryLines(T.summary.primary, draft.primary, draft.buyerPackingKop),
    ...(draft.alternative ? summaryLines(split.summary, draft.alternative, draft.buyerPackingKop) : []),
    comparisonLine(draft),
    T.summary.dispatchNote,
    ...planLines(draft.primary, T.plan.primary, T.plan.copyPrimary),
    ...(draft.alternative ? planLines(draft.alternative, split.plan, split.copy) : []),
    ...manualLines(draft.manual),
  ];
};

const pageLines = (result) => {
  if (result.undatedCount === null) return [];
  const listed = result.undated.map((entry) =>
    fill(T.header.undatedEntry, {
      id: entry.orderId,
      status: entry.status ?? T.common.unknown,
      reason: entry.reason ? labelOf(T.orderReason, entry.reason) : T.common.unknown,
    })
  );
  return [
    result.orders.length === 0 && listed.length === 0 && T.header.empty,
    fill(T.header.undatedCount, { count: result.undatedCount }),
    result.undatedCount > 0 && listed.length === 0 && T.header.undatedHint,
    ...(listed.length > 0 ? [T.header.undatedTitle, ...listed] : []),
  ];
};

/** The Ukrainian text of a prepared result, built from the projected result alone. */
const formatProcurement = (result) =>
  [
    fill(T.header.title, { at: when(result.calculatedAt) }),
    ...result.warnings.filter((code) => !SAID_IN_PLACE.has(code)).map((code) => labelOf(T.notice, code)),
    ...pageLines(result),
    ...result.orders.flatMap((draft) => ["", ...orderLines(draft)]),
    ...(result.nextCursor ? ["", fill(T.header.next, { cursor: JSON.stringify(result.nextCursor) })] : []),
  ]
    .filter((line) => line !== null && line !== undefined && line !== false)
    .join("\n");

module.exports = { buildDealerBlocks, codeLine, formatProcurement };
