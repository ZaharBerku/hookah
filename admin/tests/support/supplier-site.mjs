import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { HttpError } = require("../../src/supplier-watch/http.js");

export const BASE = "https://supplier.test/";
const PAGE_SIZE = 3;

export const fakeAdapter = {
  name: "fake",
  normalizeUrl: (raw, base = BASE) => new URL(raw, base).href,
  parseListing: (text, url) => {
    const page = JSON.parse(text);
    if (page.kind !== "listing") throw new Error(`not a listing page (${url})`);
    if (page.items.length === 0) throw new Error(`listing page has no product cards (${url})`);
    return { items: page.items, nextUrl: page.nextUrl, brands: page.brands ?? [] };
  },
  parseProduct: (text, url) => {
    const page = JSON.parse(text);
    if (page.kind !== "product") throw new Error(`not a product page (${url})`);
    return page.product;
  },
};

/** A supplier site served from memory: listings split into pages, product pages, and injected failures. */
export const createSite = () => {
  const products = new Map();
  const listings = new Map();
  const failures = new Map();
  const requests = [];
  const productUrl = ({ externalId }) => `${BASE}${externalId}_item/`;
  const card = (product) => ({
    externalId: product.externalId,
    url: productUrl(product),
    name: product.name,
    price: product.price,
    inStock: product.inStock,
  });

  const site = {
    requests,
    product(externalId, fields = {}) {
      const current = products.get(externalId) ?? {
        externalId,
        name: `Кальян Hornet ${externalId}`,
        brand: "Hornet",
        model: `M${externalId}`,
        price: 1000,
        inStock: true,
        options: [],
      };
      products.set(externalId, { ...current, ...fields });
      return productUrl(products.get(externalId));
    },
    listing(path, externalIds) {
      listings.set(path, externalIds);
    },
    fail(url, status = 500) {
      failures.set(url, status);
    },
    heal(url) {
      failures.delete(url);
    },
    pageUrl: (path, page = 1) => `${BASE}${path}${page > 1 ? `?page=${page}` : ""}`,
    async fetchText(url) {
      requests.push(url);
      if (failures.has(url)) throw new HttpError(`HTTP ${failures.get(url)}`, { url, status: failures.get(url) });
      for (const [path, ids] of listings) {
        const pages = Math.max(1, Math.ceil(ids.length / PAGE_SIZE));
        for (let page = 1; page <= pages; page += 1) {
          if (url !== site.pageUrl(path, page)) continue;
          const items = ids.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((id) => card(products.get(id)));
          const nextUrl = page < pages ? site.pageUrl(path, page + 1) : null;
          return { url, status: 200, text: JSON.stringify({ kind: "listing", items, nextUrl, brands: [{ name: "Hornet" }] }) };
        }
      }
      for (const product of products.values()) {
        if (productUrl(product) !== url) continue;
        return { url, status: 200, text: JSON.stringify({ kind: "product", product: { ...product, url } }) };
      }
      throw new HttpError("HTTP 404", { url, status: 404 });
    },
  };
  return site;
};
