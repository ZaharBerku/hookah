"use strict";

const { ADAPTER_NAMES, getAdapter } = require("../supplier-watch/adapters");
const { DEFAULT_PRIORITY, linkVerdict, optionKey, rankLinks } = require("../supplier-watch/diff");
const { FRESH_RUN_STATUSES, otherSupplierStaleReason, toTime, unusedReason } = require("../supplier-watch/freshness");
const { findBrand } = require("../supplier-watch/rules");

const SOURCE = { own: "own", storm: "storm", kalyanchik: "kalyanchik" };
const DEALER_SOURCES = new Map([
  ["stormhookah", SOURCE.storm],
  ["kalyanchik-opt", SOURCE.kalyanchik],
]);
const RETAIL_ADAPTER = "kalyanchik-retail";
const REPORT_MODE = "supplier-report-mode";
const USABLE_PRICE_SCOPES = new Set(["card", "variant"]);
const PRICE_SCOPES = new Set([...USABLE_PRICE_SCOPES, "variantRequired", "unknown"]);
const SKU_STATUSES = new Set(["verified", "missing", "review"]);

const MANUAL = {
  noIdentity: "no-identity",
  notFound: "product-not-found",
  ambiguous: "product-ambiguous",
  conflict: "identity-conflict",
  held: "restock-held",
  noSource: "no-source",
  noEligibleSource: "no-eligible-source",
};

const REJECTED = {
  out: "out",
  unknown: "unknown",
  retailOnly: "retail-only",
  unsupportedSource: "unsupported-source",
  variantRequired: "variant-required",
  variantAmbiguous: "variant-ambiguous",
  severalCards: "several-cards",
};

const WARNING = {
  quantity: "check-quantity",
  stock: "check-stock",
  link: "check-link",
  purchasePrice: "purchase-price-conflict",
  stormSku: "storm-sku-missing",
};

const isoOf = (value) => {
  const time = toTime(value);
  return time === null ? null : new Date(time).toISOString();
};

const stampOf = (value) => (typeof value === "string" ? toTime(value) : null);

const kopOf = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const kop = Math.round(Number(value) * 100);
  return Number.isSafeInteger(kop) && kop > 0 ? kop : null;
};

const textOf = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

const isRunFresh = (status) => FRESH_RUN_STATUSES.has(status);

const isSupplied = (key) => key !== null && key !== undefined;

// A product is the one document with a row that carries every key the line supplies.
const identify = (line, catalog) => {
  const supplied = [
    ...(isSupplied(line.odId) ? [["odId", catalog.byOdId]] : []),
    ...(isSupplied(line.compositeId) ? [["compositeId", catalog.byCompositeId]] : []),
  ];
  if (supplied.length === 0) return { reason: MANUAL.noIdentity };
  const known = [...new Set(supplied.flatMap(([key, index]) => index.get(line[key]) ?? []))];
  if (known.length === 0) return { reason: MANUAL.notFound };
  const matching = known.filter((documentId) =>
    catalog.rows.get(documentId).some((row) => supplied.every(([key]) => row[key] === line[key]))
  );
  if (matching.length === 1) return { documentId: matching[0] };
  return { reason: matching.length > 1 ? MANUAL.ambiguous : MANUAL.conflict };
};

// Ukrainian and published first, as the supplier watch names a product.
const nameOf = (rows) => {
  let best = null;
  for (const row of rows) {
    const rank = (row.locale === "uk" ? 2 : 0) + (row.publishedAt ? 1 : 0);
    if (!best || rank > best.rank) best = { rank, name: row.name };
  }
  return best?.name ?? null;
};

const heldUntil = (rows, time) => {
  const holds = rows.map((row) => toTime(row.restockHeldUntil)).filter((hold) => hold !== null);
  const latest = holds.length ? Math.max(...holds) : null;
  return latest !== null && latest > time ? new Date(latest).toISOString() : null;
};

// The drafts hold the cost the admin panel shows; the published rows count only when no draft has one.
const purchasePriceOf = (rows) => {
  const costs = (list) => [...new Set(list.map((row) => kopOf(row.purchasePrice)).filter((kop) => kop !== null))];
  const drafts = costs(rows.filter((row) => !row.publishedAt));
  const known = drafts.length > 0 ? drafts : costs(rows.filter((row) => row.publishedAt));
  return { kop: known.length === 1 ? known[0] : null, conflict: known.length > 1 };
};

const stockOf = (rows) => {
  const stocks = new Set(rows.map((row) => row.numberOf));
  const [stock] = stocks;
  return stocks.size === 1 && Number.isInteger(stock) && stock >= 0 ? stock : null;
};

const safeUrl = (adapter, raw) => {
  if (typeof raw !== "string" || !ADAPTER_NAMES.includes(adapter)) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const plain =
    url.protocol === "https:" &&
    url.hostname === new URL(getAdapter(adapter).baseUrl).hostname &&
    !url.username &&
    !url.password &&
    !url.port &&
    !/[?#]/.test(url.href);
  return plain ? url.href : null;
};

// A run started after the last full one has its outcome only in the supplier's latest run status.
const unfinishedRun = (link) => {
  const { item, supplier } = link;
  const latestRun = toTime(supplier.lastRunAt);
  if (latestRun === null || latestRun === toTime(supplier.lastFullRunAt)) return null;
  const observedAt = Math.max(toTime(item.lastSeenAt) ?? 0, toTime(item.lastPageAt) ?? 0);
  if (observedAt < latestRun || isRunFresh(supplier.lastRunStatus)) return null;
  return supplier.lastRunStatus === "running" ? "run-unfinished" : "run-failed";
};

// The dealer check of this very card, written by the last full run or a later run that did not fail.
const currentEvidence = (link) => {
  const { item, supplier } = link;
  const evidence = item.dealerEvidence;
  if (evidence === null || typeof evidence !== "object" || Array.isArray(evidence)) return null;
  if (
    evidence.supplierDocumentId !== supplier.documentId ||
    evidence.adapter !== supplier.adapter ||
    evidence.externalId !== String(item.externalId)
  ) {
    return null;
  }
  const runAt = stampOf(evidence.runAt);
  const fullRun = toTime(supplier.lastFullRunAt);
  const latestRun = toTime(supplier.lastRunAt);
  if (runAt === null || fullRun === null || runAt < fullRun) return null;
  if (runAt > fullRun) {
    if (latestRun === null || runAt > latestRun) return null;
    if (runAt === latestRun && !isRunFresh(supplier.lastRunStatus)) return null;
  }
  const readAt = (field) => {
    const time = stampOf(evidence[field]);
    return time !== null && time >= runAt ? new Date(time).toISOString() : null;
  };
  return { ...evidence, runAt, priceCheckedAt: readAt("priceCheckedAt"), tableCheckedAt: readAt("tableCheckedAt") };
};

const priceOf = (link, evidence) => {
  const storedKop = kopOf(link.item.costPrice);
  const checkedKop = evidence?.checkedCostKop;
  const confirmed =
    Boolean(evidence?.priceCheckedAt) &&
    Number.isSafeInteger(checkedKop) &&
    checkedKop > 0 &&
    checkedKop === storedKop;
  if (!confirmed) {
    return { priceCheckedAt: null, priceScope: "unknown", currentCostKop: null, previousCostKop: storedKop };
  }
  const priceScope = PRICE_SCOPES.has(evidence.priceScope) ? evidence.priceScope : "unknown";
  return {
    priceCheckedAt: evidence.priceCheckedAt,
    priceScope,
    currentCostKop: USABLE_PRICE_SCOPES.has(priceScope) ? checkedKop : null,
    previousCostKop: null,
  };
};

const colorOf = (evidence, key, optionId) => {
  const unverified = { colorSku: null, skuStatus: "review" };
  if (!evidence?.tableCheckedAt || !Array.isArray(evidence.colors)) return unverified;
  const rows = evidence.colors.filter((color) => optionKey(color?.name) === key);
  if (rows.length !== 1 || !SKU_STATUSES.has(rows[0].skuStatus)) return unverified;
  const [row] = rows;
  const known = (id) => id !== null && id !== undefined && id !== "";
  if (known(optionId) && known(row.optionId) && String(optionId) !== String(row.optionId)) return unverified;
  if (row.skuStatus !== "verified") return { colorSku: null, skuStatus: row.skuStatus };
  const colorSku = typeof row.colorSku === "string" && row.colorSku !== "" ? row.colorSku : null;
  return colorSku === null ? unverified : { colorSku, skuStatus: "verified" };
};

const variantOf = (link, evidence) => {
  const none = { option: null, colorSku: null, skuStatus: null, tableCheckedAt: null };
  if (link.supplier.hasOptions === false) return none;
  const listed = link.item.options.map((option) => ({
    key: optionKey(typeof option === "string" ? option : option?.name),
    id: typeof option === "string" ? null : option?.id,
  }));
  if (!link.option) {
    const hasChoice =
      listed.some(({ key }) => key) ||
      (Array.isArray(evidence?.colors) && evidence.colors.length > 0) ||
      evidence?.priceScope === "card" ||
      evidence?.priceScope === "variantRequired";
    return hasChoice ? { problem: REJECTED.variantRequired } : none;
  }
  const key = optionKey(link.option);
  const exact = listed.filter((option) => option.key === key);
  if (exact.length !== 1) return { problem: REJECTED.variantAmbiguous };
  return {
    option: link.option,
    ...colorOf(evidence, key, exact[0].id),
    tableCheckedAt: evidence?.tableCheckedAt ?? null,
  };
};

// A Storm code comes only from the check that read the card's page: the stored model may be an old one.
const modelOf = (link, source, evidence) => {
  if (source !== SOURCE.storm) return textOf(link.item.model);
  const pageAt = toTime(link.item.lastPageAt);
  return evidence && pageAt !== null && pageAt >= evidence.runAt ? textOf(evidence.stormSku) : null;
};

const sourceOf = (link) => {
  const adapter = link.supplier?.adapter ?? null;
  return DEALER_SOURCES.get(adapter) ?? adapter;
};

const candidateOf = (link, reason, detail = null) => ({
  source: sourceOf(link),
  supplierId: link.supplier?.documentId ?? null,
  itemId: link.item?.documentId ?? null,
  option: link.option ?? null,
  url: safeUrl(link.supplier?.adapter, link.item?.url),
  reason,
  detail,
});

const availability = (link, time) => {
  if (!link.item || !link.supplier) return [REJECTED.unknown, "link-broken"];
  const unused = unusedReason(link, false);
  if (unused && unused !== REPORT_MODE) return [unused, null];
  const stale = otherSupplierStaleReason(link, time) ?? unfinishedRun(link);
  const verdict = linkVerdict({ ...link, fresh: stale === null });
  if (verdict.state === "stale") return [REJECTED.unknown, stale];
  if (verdict.state === "out") return [REJECTED.out, verdict.reason];
  if (verdict.state !== "in") return [REJECTED.unknown, verdict.warning ?? "stock-unknown"];
  return null;
};

const judge = (link, time, catalog, purchase) => {
  const refuse = (reason, detail) => ({ link, rejected: candidateOf(link, reason, detail) });
  const unavailable = availability(link, time);
  const adapter = link.supplier?.adapter;
  if (adapter === RETAIL_ADAPTER && link.item) {
    return refuse(REJECTED.retailOnly, unavailable?.[1] ?? unavailable?.[0] ?? null);
  }
  if (unavailable) return refuse(...unavailable);
  const source = DEALER_SOURCES.get(adapter);
  if (!source) return refuse(REJECTED.unsupportedSource);
  const evidence = currentEvidence(link);
  const { problem, ...variant } = variantOf(link, evidence);
  if (problem) return refuse(problem);
  const { item, supplier } = link;
  const keepCost = Boolean(findBrand([item.brand, item.name].filter(Boolean), catalog.keepCostBrands));
  const { colorSku, skuStatus, tableCheckedAt, option } = variant;
  const offer = {
    source,
    supplierId: supplier.documentId,
    priority: Number.isInteger(supplier.priority) ? supplier.priority : DEFAULT_PRIORITY,
    itemId: item.documentId,
    model: modelOf(link, source, evidence),
    option,
    colorSku,
    skuStatus,
    url: safeUrl(adapter, item.url),
    checkedAt: isoOf(item.lastPageAt),
    tableCheckedAt,
    ...priceOf(link, evidence),
    purchasePriceKop: keepCost ? purchase.kop : null,
    keepCost,
  };
  const warnings = [
    ...(offer.url === null ? [WARNING.link] : []),
    ...(source === SOURCE.storm && offer.model === null ? [WARNING.stormSku] : []),
    ...(keepCost && purchase.conflict ? [WARNING.purchasePrice] : []),
  ];
  return { link, offer, warnings, report: unusedReason(link, false) === REPORT_MODE };
};

// One source may not offer two different cards for one product: they are shown and none is chosen.
const singlePerSource = (entries) => {
  const counts = new Map();
  for (const { offer } of entries) counts.set(offer.source, (counts.get(offer.source) ?? 0) + 1);
  return {
    kept: entries.filter(({ offer }) => counts.get(offer.source) === 1),
    doubled: entries.filter(({ offer }) => counts.get(offer.source) > 1),
  };
};

const ownOffer = (purchase) => ({
  source: SOURCE.own,
  supplierId: null,
  priority: null,
  itemId: null,
  model: null,
  option: null,
  colorSku: null,
  skuStatus: null,
  url: null,
  checkedAt: null,
  priceCheckedAt: null,
  tableCheckedAt: null,
  priceScope: null,
  currentCostKop: null,
  previousCostKop: null,
  purchasePriceKop: purchase.kop,
  keepCost: false,
});

const resolveProduct = ({ documentId, lines, order, catalog, time }) => {
  const rows = catalog.rows.get(documentId);
  const purchase = purchasePriceOf(rows);
  const judged = rankLinks(catalog.links.get(documentId) ?? []).map((link) => judge(link, time, catalog, purchase));
  const usable = singlePerSource(judged.filter((entry) => entry.offer && !entry.report));
  const reports = singlePerSource(judged.filter((entry) => entry.offer && entry.report));
  const doubled = new Set([...usable.doubled, ...reports.doubled]);
  const candidates = judged.flatMap((entry) => {
    if (entry.rejected) return [entry.rejected];
    return doubled.has(entry) ? [candidateOf(entry.link, REJECTED.severalCards)] : [];
  });
  const reportOffers = reports.kept.map(({ offer }) => ({ ...offer, reason: REPORT_MODE }));
  const quantity = lines.reduce((sum, line) => sum + line.quantity, 0);

  const until = heldUntil(rows, time);
  if (until) {
    const available = usable.kept.map(({ link }) => candidateOf(link, null));
    return {
      manual: { reason: MANUAL.held, until, candidates: [...available, ...candidates], referenceOffers: reportOffers },
    };
  }

  const positions = lines.map((line) => line.position);
  const group = {
    key: documentId,
    name: nameOf(rows),
    lines,
    quantity,
    rejected: candidates.map((candidate) => ({ positions, ...candidate })),
  };
  if (catalog.ownStock.has(documentId)) {
    const available = stockOf(rows);
    const reserved = order.reserved === true;
    const short = !reserved && (available === null || available < quantity);
    return {
      group: {
        ...group,
        offers: [ownOffer(purchase)],
        referenceOffers: [
          ...usable.kept.map(({ offer }) => ({ ...offer, reason: "own-stock" })),
          ...reportOffers,
        ],
        warnings: [...(short ? [WARNING.stock] : []), ...(purchase.conflict ? [WARNING.purchasePrice] : [])],
        stock: { reserved, available },
      },
    };
  }
  if (usable.kept.length === 0) {
    const reason = judged.length === 0 ? MANUAL.noSource : MANUAL.noEligibleSource;
    return { manual: { reason, until: null, candidates, referenceOffers: reportOffers } };
  }
  const warnings = [
    ...(quantity >= 2 ? [WARNING.quantity] : []),
    ...usable.kept.flatMap((entry) => entry.warnings),
  ];
  return {
    group: {
      ...group,
      offers: usable.kept.map(({ offer }) => offer),
      referenceOffers: reportOffers,
      warnings: [...new Set(warnings)],
      stock: null,
    },
  };
};

// `offers` may be bought from; `referenceOffers`, `rejected` and `manual` are shown and never chosen.
const resolveOffers = (order, catalog, now) => {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError("A valid calculation time is required");
  }
  const time = now.getTime();
  const manual = [];
  const leave = (line, key, { reason, until = null, candidates = [], referenceOffers = [] }) =>
    manual.push({ ...line, key, reason, until, candidates, referenceOffers });
  const demand = new Map();
  for (const line of order.lines) {
    const { documentId, reason } = identify(line, catalog);
    if (reason) leave(line, null, { reason });
    else demand.set(documentId, [...(demand.get(documentId) ?? []), line]);
  }
  const groups = [];
  for (const [documentId, lines] of demand) {
    const resolved = resolveProduct({ documentId, lines, order, catalog, time });
    if (resolved.group) groups.push(resolved.group);
    else for (const line of lines) leave(line, documentId, resolved.manual);
  }
  return { groups, manual: manual.sort((a, b) => a.position - b.position) };
};

// Units per supplier card and option across assigned groups; an empty SKU never joins two cards.
const sourceDemand = (assignments) => {
  const totals = new Map();
  for (const { group, offer } of assignments) {
    const { source, itemId, option, colorSku } = offer;
    const key = itemId === null ? `${source}\n${group.key}` : `${source}\n${itemId}\n${optionKey(option)}`;
    const total = totals.get(key) ?? { source, itemId, option, colorSku, quantity: 0, positions: [] };
    total.quantity += group.quantity;
    total.positions.push(...group.lines.map((line) => line.position));
    totals.set(key, total);
  }
  return [...totals.values()].map((total) => ({
    ...total,
    positions: total.positions.sort((a, b) => a - b),
    warnings: total.source !== SOURCE.own && total.quantity >= 2 ? [WARNING.quantity] : [],
  }));
};

module.exports = { MANUAL, REJECTED, SOURCE, WARNING, resolveOffers, sourceDemand };
