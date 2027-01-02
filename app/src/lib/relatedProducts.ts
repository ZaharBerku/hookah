import { gql } from "@apollo/client";
import { print } from "graphql";
import { createHash } from "node:crypto";

import { fetchAllPages, type CatalogRow } from "@/lib/catalogProducts";
import { groupPageTag, markCatalogDegraded } from "@/lib/catalogRead";
import { isRemovedCatalogPath } from "@/lib/removedCatalog";
import { cachedCatalog } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import { isInStock } from "@/utils/helpers/stock";
import { getProductPath } from "@/utils/seo/productPath";
import {
  isProductPath,
  parseOdId,
  parseProductUrl,
  productUrl
} from "@/utils/seo/productRoute";

const query = gql`
  query GetRelatedProducts(
    $locale: I18NLocaleCode!
    $filters: ProductFiltersInput!
    $page: Int!
  ) {
    products: products_connection(
      locale: $locale
      filters: $filters
      sort: "compositeId:asc"
      pagination: { page: $page, pageSize: 250 }
    ) {
      data {
        documentId
        attributes {
          compositeId
          locale
          name
          numberOf
          category {
            data {
              attributes {
                name
              }
            }
          }
          type {
            data {
              attributes {
                slugType
              }
            }
          }
          brand {
            data {
              attributes {
                slug
              }
            }
          }
        }
      }
      meta {
        pagination {
          pageCount
          total
        }
      }
    }
  }
`;

export type ProductPath = NonNullable<ReturnType<typeof getProductPath>>;
type Locale = "uk" | "ru";

export interface RelatedProduct {
  compositeId: string;
  odId: number;
  name: string;
  href: string;
  inStock: boolean;
}

const relatedGroup = (
  rows: CatalogRow[],
  locale: Locale,
  [category, group]: ProductPath
) => {
  const products = new Map<string, RelatedProduct>();
  for (const row of rows) {
    const product = row?.attributes;
    const path = getProductPath(product);
    if (
      !isProductPath(path) ||
      path[0] !== category ||
      path[1] !== group ||
      product.locale !== locale ||
      typeof product.name !== "string" ||
      !product.name.trim() ||
      product.numberOf == null
    )
      continue;
    const href = productUrl(locale, path);
    const odId = parseOdId(product.compositeId);
    if (!odId || !parseProductUrl(href) || isRemovedCatalogPath(href)) continue;
    products.set(product.compositeId, {
      compositeId: product.compositeId,
      odId,
      name: product.name.trim(),
      href,
      inStock: isInStock(product.numberOf)
    });
  }
  if (!products.size) throw new Error("Missing related product group");
  return Array.from(products.values()).sort(
    (a, b) => a.odId - b.odId || a.href.localeCompare(b.href)
  );
};

export async function loadRelatedGroup(path: ProductPath, locale: Locale) {
  const [category, group] = path;
  const filters = {
    category: { name: { eq: category } },
    ...(path.length === 3
      ? { brand: { slug: { eq: group } } }
      : { type: { slugType: { eq: group } } })
  };
  try {
    // A long slug in the recovery tag would fall back to purging the whole catalog.
    const pageId = createHash("sha256")
      .update(path[path.length - 1])
      .digest("base64url");
    return await withTimeout(
      cachedCatalog(
        [print(query), locale, category, group],
        async (signal) => {
          const rows = await fetchAllPages(
            query,
            { locale, filters },
            signal,
            undefined,
            { rejectDocumentOverlap: true }
          );
          return relatedGroup(rows, locale, path);
        },
        {
          pageTags: [groupPageTag(`related:${locale}:${pageId}`)],
          identities: (items: RelatedProduct[]) =>
            items.map(({ compositeId }) => `${locale}:${compositeId}`)
        }
      ),
      4000,
      "Related products timed out"
    );
  } catch (error) {
    console.error("Related products could not be loaded", error);
    markCatalogDegraded();
    return [];
  }
}

const MAX_RELATED = 4;

export function selectRelatedProducts(
  group: RelatedProduct[],
  compositeId: string,
  exclude: string[]
) {
  const start = group.findIndex((item) => item.compositeId === compositeId);
  if (start < 0) return [];
  const seen = new Set([compositeId, ...exclude].map(parseOdId));
  const selected: RelatedProduct[] = [];
  // Alternate both ways around the group so even its ends and sold out items receive links.
  for (let step = 1; step < group.length; step++) {
    const offset = step % 2 ? (step + 1) / 2 : -step / 2;
    const item = group[(start + offset + group.length) % group.length];
    if (seen.has(item.odId)) continue;
    selected.push(item);
    seen.add(item.odId);
    if (selected.length === MAX_RELATED) break;
  }
  return selected;
}
