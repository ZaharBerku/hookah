"use strict";

const { ADAPTER_NAMES, getAdapter } = require("../supplier-watch/adapters");
const { holdsCard, stampOf, stampedBy } = require("../supplier-watch/dealer-evidence");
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
  dealerUnchecked: "dealer-card-unchecked",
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

const kopOf = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const kop = Math.round(Number(value) * 100);
  return Number.isSafeInteger(kop) && kop > 0 ? kop : null;
};

// An accounting cost of zero is a real cost; a dealer price of zero is not a price.
const accountingKopOf = (value) => {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return null;
  const kop = Math.round(Number(value) * 100);
  return Number.isSafeInteger(kop) && kop >= 0 ? kop + 0 : null;
};

const textOf = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

const isRunFresh = (status) => FRESH_RUN_STATUSES.has(status);

const isSupplied = (key) => key !== null && key !== undefined;

// A product is the one document with a row that carries every key the line supplies.
// `named` lists the products the keys point at when they do not settle on one.
const identify = (line, catalog) => {
  const supplied = [
    ...(isSupplied(line.odId) ? [["odId", catalog.byOdId]] : []),
    ...(isSupplied(line.compositeId) ? [["compositeId", catalog.byCompositeId]] : []),
  ];
  if (supplied.length === 0) return { reason: MANUAL.noIdentity };
  const namedBy = (documentId) => supplied.filter(([key, index]) => (index.get(line[key]) ?? []).includes(documentId)).map(([key]) => key);
  const known = [...new Set(supplied.flatMap(([key, index]) => index.get(line[key]) ?? []))];
  if (known.length === 0) return { reason: MANUAL.notFound };
  const matching = known.filter((documentId) =>
    catalog.rows.get(documentId).some((row) => supplied.every(([key]) => row[key] === line[key]))
  );
  if (matching.length === 1) return { documentId: matching[0] };
  return {
    reason: matching.length > 1 ? MANUAL.ambiguous : MANUAL.conflict,
    named: known.map((documentId) => ({ documentId, matchedBy: namedBy(documentId) })),
  };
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
  const costs = (list) => [...new Set(list.map((row) => accountingKopOf(row.purchasePrice)).filter((kop) => kop !== null))];
  const drafts = costs(rows.filter((row) => !row.publishedAt));
  const known = drafts.length > 0 ? drafts : costs(rows.filter((row) => row.publishedAt));
  return { kop: known.length === 1 ? known[0] : null, conflict: known.length > 1 };
};

const stockOf = (rows) => {
  const stocks = new Set(rows.map((row) => row.numberOf));
  const [stock] = stocks;
  return stocks.size === 1 && Number.isInteger(stock) && stock >= 0 ? stock : null;
};

const FILE_SEGMENT = /\.(php|xml)$/i;

// Addresses of a site that are not product cards, by their first part below the language: the service pages,
// catalogue sections and brand pages the site's own pages link to. Storm marks a Ukrainian page with "-uk".
const OTHER_PAGES = {
  stormhookah: new Set([
    "about_us", "delivery", "image", "informatsiia-pro-dostavku", "novynky", "opt", "optovym-kliientam-stormhookah",
    "polityka-konfidentsiinosti", "privacy", "pro-nas", "terms", "uhoda-korystuvacha",
    "vazhlyva-informatsiia-pro-dostavku-zamovlen", "vazhnaia-ynformatsyia-o-dostavke-zakazov",
    "aksesuary", "beztiutiunova-sumish-swipe", "bonhy-ta-aksesuary", "chashi-dlia-kalianu", "kaliany", "kolby",
    "kolby-ukrayna-ruchnye", "komplektuiuchi", "vuhillia-ta-kontrol-zharu",
    "adalya-hookah-1", "blade-hookah", "chashy-grynbowls", "gusto-bowls", "lavart-hookah", "moze-amotion-hookah-1",
    "solaris", "steamulation", "storm-hookah", "sunpipe-1", "swipe", "totem-hookah", "unltd",
  ]),
  "kalyanchik-retail": new Set([
    "catalog", "contact-us", "delivery", "image", "news", "o-magazine2", "obmen-vozvrat", "zarabatyvaj-s-kaljanchik",
    "accessories", "bongi-i-aksessuary", "component", "kaljany", "rashodniki",
  ]),
};

const isOtherPage = (adapterName, segment) => {
  const pages = OTHER_PAGES[adapterName];
  const name = segment.toLowerCase();
  return Boolean(pages) && (pages.has(name) || pages.has(name.replace(/-uk$/, "")));
};

const segmentsOf = (href) => new URL(href).pathname.split("/").filter(Boolean);

// The card's own page: the address the adapter itself would store, below the site root, not a file or a known
// page of another kind, and for a supplier whose card addresses carry the card number, with the number of this card.
const safeUrl = (adapterName, raw, externalId) => {
  if (typeof raw !== "string" || !ADAPTER_NAMES.includes(adapterName)) return null;
  const adapter = getAdapter(adapterName);
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port || /[?#]/.test(url.href)) return null;
    if (adapter.normalizeUrl(raw) !== url.href) return null;
    const segments = segmentsOf(url.href);
    const rootDepth = segmentsOf(adapter.normalizeUrl(adapter.baseUrl)).length;
    if (segments.length <= rootDepth) return null;
    if (segments.some((segment) => FILE_SEGMENT.test(segment)) || isOtherPage(adapterName, segments[rootDepth])) return null;
    if (adapter.externalIdFromUrl) {
      const cardId = adapter.externalIdFromUrl(url.href);
      if (cardId === null || cardId !== String(externalId)) return null;
    }
    return url.href;
  } catch {
    return null;
  }
};

const cardUrl = (link) => safeUrl(link.supplier?.adapter, link.item?.url, link.item?.externalId);

// The dealer check stored for this very card, whatever came of the run that made it.
const ownEvidence = (link) => {
  const { item, supplier } = link;
  const evidence = item.dealerEvidence;
  if (evidence === null || typeof evidence !== "object" || Array.isArray(evidence)) return null;
  const sameCard =
    evidence.supplierDocumentId === supplier.documentId &&
    evidence.adapter === supplier.adapter &&
    evidence.externalId === String(item.externalId);
  return sameCard && stampOf(evidence.runAt) !== null ? evidence : null;
};

// A stored check that names another supplier, adapter or card, or cannot be read, says the card was not what
// the crawl took it for: nothing stored for it counts until a run checks the card under its own identity.
const foreignCheck = (link) => {
  const stored = link.item.dealerEvidence;
  return stored !== null && stored !== undefined && ownEvidence(link) === null ? "identity-unconfirmed" : null;
};

// A usable full run of a dealer supplier stores its ID on the supplier, and a confirmed check carries the ID stored then.
// Start times can repeat or go back, so only a check with the supplier's ID says the latest such run counts the card.
const outsideFullRun = (link) => {
  const fullRunId = link.supplier.dealerFullRunId;
  if (typeof fullRunId !== "string" || fullRunId === "" || link.item.state === "gone") return false;
  return link.item.dealerEvidence?.fullRunId !== fullRunId;
};

// An unconfirmed visit keeps the reason of its own run, so only a confirmed check or none is refused here.
const missedFullRun = (link) => {
  const stored = link.item.dealerEvidence;
  const visited = stored !== null && typeof stored === "object" && !Array.isArray(stored) && !isRunFresh(stored.runStatus);
  return !visited && outsideFullRun(link) ? "not-seen-this-run" : null;
};

const observedAt = (item) => Math.max(toTime(item.lastSeenAt) ?? 0, toTime(item.lastPageAt) ?? 0);

// A run confirms its checks only when it ends usable and still holds the supplier: the card of a run that
// failed, was blocked or lost the supplier stays unknown however many later runs start and end.
const unconfirmedRun = (link) => {
  const evidence = ownEvidence(link);
  if (!evidence || isRunFresh(evidence.runStatus)) return null;
  if (!holdsCard(evidence, link.item)) return null;
  const { supplier } = link;
  return toTime(supplier.lastRunAt) === stampOf(evidence.runAt) && supplier.lastRunStatus === "running" ? "run-unfinished" : "run-failed";
};

// A confirmed check of the supplier's current full run whose visit left the latest stamp of the card is the last
// word on the card: a run that starts beside that visit by the clock and never wrote the card changes nothing.
const ownVisit = (link) => {
  const evidence = ownEvidence(link);
  const fullRunId = link.supplier.dealerFullRunId;
  if (!evidence || !isRunFresh(evidence.runStatus) || typeof fullRunId !== "string" || fullRunId === "") return false;
  return evidence.fullRunId === fullRunId && observedAt(link.item) === stampOf(evidence.visitAt);
};

// A card without such a check has the outcome of the run that saw it only in the supplier's latest status.
const unfinishedRun = (link) => {
  const { item, supplier } = link;
  const latestRun = toTime(supplier.lastRunAt);
  if (latestRun === null || latestRun === toTime(supplier.lastFullRunAt)) return null;
  if (observedAt(item) < latestRun || isRunFresh(supplier.lastRunStatus) || ownVisit(link)) return null;
  return supplier.lastRunStatus === "running" ? "run-unfinished" : "run-failed";
};

// The confirmed check of this card, made by the last full run or a later one, no later than the card was seen.
const currentEvidence = (link) => {
  const { item, supplier } = link;
  const evidence = ownEvidence(link);
  if (!evidence || !isRunFresh(evidence.runStatus)) return null;
  const runAt = stampOf(evidence.runAt);
  const fullRun = toTime(supplier.lastFullRunAt);
  const latestRun = toTime(supplier.lastRunAt);
  const seenAt = toTime(item.lastSeenAt);
  if (fullRun === null || runAt < fullRun || latestRun === null || (runAt > latestRun && !ownVisit(link))) return null;
  const stamped = stampedBy(evidence, item.lastSeenAt);
  if (seenAt === null || (seenAt < runAt && !stamped)) return null;
  // A read is dated by the clock of the crawl, so the visit that stamped the card bounds it by its own start.
  const readFrom = stamped ? Math.min(runAt, seenAt) : runAt;
  const readAt = (field) => {
    const time = stampOf(evidence[field]);
    return time !== null && time >= readFrom ? new Date(time).toISOString() : null;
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
    // The dealer's own word that the card has a choice holds whether or not its price or run was confirmed,
    // and a dealer read that found none takes it back only once its run is confirmed.
    const own = ownEvidence(link);
    const hasChoice =
      listed.some(({ key }) => key) ||
      own?.choice === true ||
      (own?.choiceBefore === true && !isRunFresh(own.runStatus)) ||
      (Array.isArray(evidence?.colors) && evidence.colors.length > 0) ||
      evidence?.priceScope === "card" ||
      evidence?.priceScope === "variantRequired";
    if (hasChoice) return { problem: REJECTED.variantRequired };
    // Only the dealer card can show that it has no choice, so a card no confirmed dealer read ever saw proves nothing.
    const seenWithout = own?.noChoiceBefore === true || (own?.choice === false && isRunFresh(own.runStatus));
    return seenWithout ? none : { problem: REJECTED.dealerUnchecked };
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
  const read = evidence && pageAt !== null && (pageAt >= evidence.runAt || stampedBy(evidence, link.item.lastPageAt));
  return read ? textOf(evidence.stormSku) : null;
};

const sourceOf = (link) => {
  const adapter = link.supplier?.adapter ?? null;
  return DEALER_SOURCES.get(adapter) ?? adapter;
};

const candidateOf = (link, reason, detail = null) => {
  const url = cardUrl(link);
  return {
    source: sourceOf(link),
    supplierId: link.supplier?.documentId ?? null,
    itemId: link.item?.documentId ?? null,
    option: link.option ?? null,
    url,
    reason,
    detail,
    warnings: link.item && url === null ? [WARNING.link] : [],
  };
};

const availability = (link, time) => {
  if (!link.item || !link.supplier) return [REJECTED.unknown, "link-broken"];
  const unused = unusedReason(link, false);
  if (unused && unused !== REPORT_MODE) return [unused, null];
  const stale =
    otherSupplierStaleReason(link, time) ??
    missedFullRun(link) ??
    foreignCheck(link) ??
    unconfirmedRun(link) ??
    unfinishedRun(link) ??
    (outsideFullRun(link) ? "not-seen-this-run" : null);
  const verdict = linkVerdict({ ...link, fresh: stale === null });
  if (verdict.state === "stale") return [REJECTED.unknown, stale];
  if (verdict.state === "out") return [REJECTED.out, verdict.reason];
  if (verdict.state !== "in") return [REJECTED.unknown, verdict.warning ?? "stock-unknown"];
  return null;
};

const judge = (link, time) => {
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
    url: cardUrl(link),
    checkedAt: isoOf(item.lastPageAt),
    tableCheckedAt,
    ...priceOf(link, evidence),
  };
  const warnings = [
    ...(offer.url === null ? [WARNING.link] : []),
    ...(source === SOURCE.storm && offer.model === null ? [WARNING.stormSku] : []),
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

// A kept-cost brand is named by the product or by a card it may be bought from, and then every card of the
// product is costed by the one manual cost. A card that is only shown marks no card but itself.
const costedBy = (rows, purchase, usable, brands) => {
  const names = (texts) => Boolean(findBrand(texts.filter(Boolean), brands));
  const marked = ({ link }) => names([link.item.brand, link.item.name]);
  const kept = names(rows.map((row) => row.name)) || usable.some(marked);
  return (entry) => {
    const keepCost = kept || marked(entry);
    return {
      ...entry,
      offer: { ...entry.offer, purchasePriceKop: keepCost ? purchase.kop : null, keepCost },
      warnings: [...entry.warnings, ...(keepCost && purchase.conflict ? [WARNING.purchasePrice] : [])],
    };
  };
};

// Every card of a product, judged: `usable` may be bought from, `reports` and `candidates` are only shown.
const judgeProduct = (documentId, catalog, time) => {
  const rows = catalog.rows.get(documentId);
  const purchase = purchasePriceOf(rows);
  const judged = rankLinks(catalog.links.get(documentId) ?? []).map((link) => judge(link, time));
  const usable = singlePerSource(judged.filter((entry) => entry.offer && !entry.report));
  const reports = singlePerSource(judged.filter((entry) => entry.offer && entry.report));
  const costed = costedBy(rows, purchase, usable.kept, catalog.keepCostBrands);
  const [bought, shown] = [usable.kept.map(costed), reports.kept.map(costed)];
  const doubled = new Set([...usable.doubled, ...reports.doubled]);
  const candidates = judged.flatMap((entry) => {
    if (entry.rejected) return [entry.rejected];
    return doubled.has(entry) ? [candidateOf(entry.link, REJECTED.severalCards)] : [];
  });
  const referenceOf = (reason) => ({ offer, warnings }) => ({ ...offer, reason, warnings });
  return {
    rows,
    purchase,
    linked: judged.length > 0,
    usable: bought,
    available: bought.map(({ link }) => candidateOf(link, null)),
    candidates,
    ownReferences: bought.map(referenceOf("own-stock")),
    reportOffers: shown.map(referenceOf(REPORT_MODE)),
  };
};

// The cards of each product the keys of an unsettled line point at, for a person to pick from; each says
// which product it belongs to and which key named it.
const namedCards = (named, catalog, time) => {
  const candidates = [];
  const referenceOffers = [];
  for (const { documentId, matchedBy } of named) {
    const judged = judgeProduct(documentId, catalog, time);
    const label = (entry) => ({ ...entry, productKey: documentId, matchedBy });
    candidates.push(...[...judged.available, ...judged.candidates].map(label));
    referenceOffers.push(...judged.reportOffers.map(label));
  }
  return { candidates, referenceOffers };
};

const resolveProduct = ({ documentId, lines, order, catalog, time }) => {
  const { rows, purchase, linked, usable, available, candidates, ownReferences, reportOffers } = judgeProduct(documentId, catalog, time);
  const quantity = lines.reduce((sum, line) => sum + line.quantity, 0);

  const until = heldUntil(rows, time);
  if (until) {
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
    const inStock = stockOf(rows);
    const reserved = order.reserved === true;
    const short = !reserved && (inStock === null || inStock < quantity);
    return {
      group: {
        ...group,
        offers: [ownOffer(purchase)],
        referenceOffers: [...ownReferences, ...reportOffers],
        warnings: [...(short ? [WARNING.stock] : []), ...(purchase.conflict ? [WARNING.purchasePrice] : [])],
        stock: { reserved, available: inStock },
      },
    };
  }
  if (usable.length === 0) {
    const reason = linked ? MANUAL.noEligibleSource : MANUAL.noSource;
    return { manual: { reason, until: null, candidates, referenceOffers: reportOffers } };
  }
  const warnings = [
    ...(quantity >= 2 ? [WARNING.quantity] : []),
    ...usable.flatMap((entry) => entry.warnings),
  ];
  return {
    group: {
      ...group,
      offers: usable.map(({ offer }) => offer),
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
    const { documentId, reason, named } = identify(line, catalog);
    if (reason) leave(line, null, { reason, ...(named ? namedCards(named, catalog, time) : {}) });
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

// What the supplier would recognise as one article: a verified colour SKU of one variant at the wholesaler,
// the current product code at Storm. Anything less stays with its own card.
const articleOf = ({ source, model, option, colorSku, skuStatus }) => {
  if (source === SOURCE.kalyanchik) return skuStatus === "verified" && textOf(colorSku) ? `${colorSku}\n${optionKey(option)}` : null;
  if (source === SOURCE.storm) return option ? null : textOf(model);
  return null;
};

// Units per article of a source across assigned groups; cards without a proven article are never joined.
const sourceDemand = (assignments) => {
  const totals = new Map();
  for (const { group, offer } of assignments) {
    const { source, itemId = null, model = null, option = null, colorSku = null } = offer;
    const article = articleOf(offer);
    const key =
      itemId === null
        ? `${source}\nproduct\n${group.key}`
        : article === null
          ? `${source}\ncard\n${itemId}\n${optionKey(option)}`
          : `${source}\narticle\n${article}`;
    const total = totals.get(key) ?? { source, itemId, itemIds: [], model, option, colorSku, quantity: 0, positions: [] };
    if (itemId !== null && !total.itemIds.includes(itemId)) total.itemIds.push(itemId);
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
