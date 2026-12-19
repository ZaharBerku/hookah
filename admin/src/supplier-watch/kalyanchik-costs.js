"use strict";

const append = (map, key, value) => {
  const entries = map.get(key) ?? [];
  entries.push(value);
  if (!map.has(key)) map.set(key, entries);
};

const collectRetail = (observations, externalIdFromUrl) => {
  const urlIds = new Map();
  const bind = (url, id) => {
    if (!url || !id) return;
    append(urlIds, url, id);
    const urlId = externalIdFromUrl(url);
    if (urlId && urlId !== id) append(urlIds, url, urlId);
  };

  for (const { card, page } of observations) {
    bind(card.url, card.externalId);
    if (!page) continue;
    for (const url of [card.url, page.url, page.responseUrl]) bind(url, page.externalId);
  }
  const idsByUrl = new Map([...urlIds].map(([url, ids]) => [url, [...new Set(ids)]]));
  const retail = new Map();
  for (const { card, page, run } of observations) {
    if (page) {
      append(retail, page.externalId, { price: page.price, invalid: page.price === null, inStock: page.inStock, run });
    }
    // A card's ID or its own page can identify retail even when that URL is shared as an alias.
    const directId = card.externalId ?? page?.externalId;
    const ids = directId ? [directId] : idsByUrl.get(card.url) ?? [];
    for (const id of ids) {
      const ambiguous = ids.length > 1;
      append(retail, id, {
        price: ambiguous ? null : card.price,
        invalid: card.priceInvalid || (ambiguous && card.price !== null),
        inStock: card.inStock,
        run,
      });
    }
  }
  return { idsByUrl, retail };
};

const hasInvalidRetail = (entries) => entries?.some(({ invalid }) => invalid) ?? false;

const verifyCosts = ({ idsByUrl, retail }, costs, incomplete, listingUrlOf) => {
  const byId = new Map();
  for (const card of costs) {
    if (card.price === null) continue;
    const ids = idsByUrl.get(card.url) ?? [];
    if (ids.length > 1) {
      incomplete.add(card.listingUrl);
      continue;
    }
    const id = card.externalId ?? ids[0];
    if (id) append(byId, id, card);
  }

  const verified = new Map();
  let matchedCount = 0;
  let equalCount = 0;
  for (const id of new Set([...retail.keys(), ...byId.keys()])) {
    const entries = retail.get(id) ?? [];
    const cards = byId.get(id) ?? [];
    const prices = entries.map(({ price }) => price).filter((price) => price !== null);
    const costs = new Set(cards.map(({ price }) => price));
    const [cost] = costs;
    const confirmed = prices.length > 0 && !hasInvalidRetail(entries);
    if (confirmed && costs.size > 0) {
      matchedCount += 1;
      if (cards.some((card) => prices.some((price) => Math.abs(price - card.price) < 0.005))) equalCount += 1;
    }
    if (confirmed && costs.size === 1 && prices.every((price) => cost <= 1.5 * price)) {
      verified.set(id, cost);
    } else if (costs.size > 1 || (entries.length > 0 && (costs.size > 0 || entries.some(({ inStock }) => inStock)))) {
      for (const card of cards) incomplete.add(card.listingUrl);
      for (const { run } of entries) if (run?.status === "ok") incomplete.add(listingUrlOf(run));
    }
  }

  if (matchedCount < 3 || equalCount * 2 <= matchedCount) return { verified };
  return {
    verified: new Map(),
    warning: {
      code: "kalyanchik-dealer-cost-equals-retail",
      equalCount,
      matchedCount,
      message: `Kalyanchik dealer prices matched retail for ${equalCount} of ${matchedCount} items; previous costs are kept`,
    },
  };
};

module.exports = { append, collectRetail, hasInvalidRetail, verifyCosts };
