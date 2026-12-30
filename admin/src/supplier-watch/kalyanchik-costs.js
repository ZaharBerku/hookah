"use strict";

const append = (map, key, value) => {
  const entries = map.get(key) ?? [];
  entries.push(value);
  if (!map.has(key)) map.set(key, entries);
};

const collectRetail = (observations, externalIdFromUrl) => {
  const urlIds = new Map();
  const redirected = new Set();
  const bind = (url, id) => {
    if (url && id && !externalIdFromUrl(url)) append(urlIds, url, id);
  };

  for (const { card, page } of observations) {
    if (!page) continue;
    if (card.externalId && card.externalId !== page.externalId) redirected.add(card.url);
    for (const url of [card.url, page.url, page.responseUrl]) bind(url, page.externalId);
  }
  const idsByUrl = new Map([...urlIds].map(([url, ids]) => [url, [...new Set(ids)]]));
  const retail = new Map();
  for (const { card, page, run } of observations) {
    if (page) {
      append(retail, page.externalId, { price: page.price, invalid: page.price === null, inStock: page.inStock, name: page.name, run });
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
        name: card.name,
        run,
      });
    }
  }
  return { idsByUrl, redirected, retail };
};

const confirmedId = ({ idsByUrl, redirected }, card) => {
  const ids = idsByUrl.get(card.url) ?? [];
  const id = card.externalId ?? (ids.length === 1 ? ids[0] : null);
  return /^\d+$/.test(id ?? "") && !redirected.has(card.url) ? id : null;
};

// Guest cards carry no variants, so only cards read in the dealer view are grouped.
const groupDealerCards = (evidence, costs) => {
  const groups = new Map();
  for (const card of costs) {
    const id = card.variants ? confirmedId(evidence, card) : null;
    if (id !== null) append(groups, String(id), card);
  }
  return groups;
};

const verifyCosts = (evidence, costs, incomplete, listingUrlOf) => {
  const { retail } = evidence;
  const byId = new Map();
  for (const card of costs) {
    if (card.price === null && card.rrp == null && !card.rrpInvalid) continue;
    const id = confirmedId(evidence, card);
    if (id !== null) append(byId, id, card);
    else incomplete.add(card.listingUrl);
  }

  const verified = new Map();
  const rejectedRetailCosts = new Map();
  let dealerRrpRejected = false;
  for (const id of new Set([...retail.keys(), ...byId.keys()])) {
    const entries = retail.get(id) ?? [];
    const cards = byId.get(id) ?? [];
    const retailPrice = entries.reduce((lowest, { price }) => price === null ? lowest : Math.min(lowest, price), Infinity);
    const costs = new Set(cards.map(({ price }) => price).filter((price) => price !== null));
    const [cost] = costs;
    const confirmed = Number.isFinite(retailPrice) && !entries.some(({ invalid }) => invalid);
    const rrps = new Set(cards.map(({ rrp }) => rrp).filter((rrp) => rrp != null));
    const minimumRrp = Math.min(...rrps);
    const atOrAboveRrp = [...costs].some((price) => price >= minimumRrp);
    const ambiguousRrp = rrps.size > 1 || cards.some(({ rrpInvalid }) => rrpInvalid);
    const matchesRetail = confirmed && costs.size === 1 && entries.some(({ price }) => price === cost);
    if (atOrAboveRrp || matchesRetail) {
      const [name] = entries.map(({ name }) => name).filter(Boolean).sort();
      rejectedRetailCosts.set(id, name ?? id);
      dealerRrpRejected ||= atOrAboveRrp;
      continue;
    }
    if (confirmed && !ambiguousRrp && costs.size === 1 && cost <= 1.5 * retailPrice) {
      verified.set(id, cost);
      continue;
    }
    if (costs.size > 1 || (entries.length > 0 && (costs.size > 0 || entries.some(({ inStock }) => inStock)))) {
      for (const card of cards) incomplete.add(card.listingUrl);
      for (const { run } of entries) if (run?.status === "ok") incomplete.add(listingUrlOf(run));
    }
  }
  return { verified, rejectedRetailCosts, dealerRrpRejected };
};

module.exports = { append, collectRetail, groupDealerCards, verifyCosts };
