import { loadCatalogProducts } from "@/lib/catalogProducts";
import { cachedCatalog } from "@/lib/server";
import {
  type ProductIndex,
  buildProductIndex,
  lookupProductPath,
  parseOdId
} from "@/utils/seo/productRoute";

type Locale = "uk" | "ru";
type Indexes = Record<Locale, ProductIndex>;

// A new token is stored each time the catalog tag is dropped, so a changed
// token means the index kept in memory is out of date.
const readIndexVersion = () =>
  cachedCatalog(
    ["product-index-version"],
    async () => `${Date.now()}-${Math.random()}`
  );

let current: { version: string; indexes: Promise<Indexes> } | undefined;

const loadIndexes = async () => {
  const version = await readIndexVersion();
  if (current?.version !== version) {
    const indexes = loadCatalogProducts().then(({ uk, ru }) => ({
      uk: buildProductIndex(uk, uk),
      ru: buildProductIndex(uk, ru)
    }));
    const entry = { version, indexes };
    current = entry;
    indexes.catch(() => {
      if (current === entry) current = undefined;
    });
  }
  return current.indexes;
};

export const findProductPath = async (locale: Locale, compositeId: string) => {
  if (parseOdId(compositeId) === undefined) return;
  const indexes = await loadIndexes();
  return lookupProductPath(indexes[locale], compositeId);
};
