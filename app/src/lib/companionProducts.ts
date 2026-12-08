import { gql } from "@apollo/client";

import { addPageTags, productPageTag } from "@/lib/catalogRead";
import { markDegradedRender } from "@/lib/degradedRender";
import { cachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { getProductPath } from "@/utils/seo/productPath";
import { isProductPath, productUrl } from "@/utils/seo/productRoute";

const query = gql`
  query GetCompanionProducts($compositeId: String!, $locale: I18NLocaleCode!) {
    companionProducts(
      compositeId: $compositeId
      locale: $locale
      includeSoldOut: true
    ) {
      name
      inStock
      imageUrl
      compositeId
      category
      brandSlug
      typeSlug
      price
      discount
    }
  }
`;

interface Row {
  name: string;
  inStock: boolean;
  imageUrl: string | null;
  compositeId: string;
  category: string;
  brandSlug: string;
  typeSlug?: string;
  price: number;
  discount?: number | null;
}

export interface Companion {
  compositeId: string;
  href: string;
  name: string;
  category: string;
  imageUrl: string | null;
  price: number;
  discount: number | null;
}

export async function loadCompanionProducts(
  compositeId: string,
  locale: "uk" | "ru",
  { onPage = false }: { onPage?: boolean } = {}
): Promise<Companion[]> {
  try {
    const { data } = await withTimeout(
      cachedQuery({
        query,
        variables: { compositeId, locale },
        // A product page shows a product that exists: even an empty answer is kept for outages,
        // and a page that kept an older answer is replaced once the new one is stored.
        ...(onPage && {
          storeWhen: () => "store" as const,
          pageTags: [productPageTag(compositeId)]
        })
      }),
      4000,
      "Companion products timed out"
    );
    const rows = data.companionProducts as Row[];
    // A publication of a listed product replaces the pages that show it, or would once it is back in stock.
    addPageTags(rows.map(({ compositeId }) => productPageTag(compositeId)));
    return rows.flatMap((row) => {
      if (!row.inStock) return [];
      const path = getProductPath({
        category: { data: { attributes: { name: row.category } } },
        brand: { data: { attributes: { slug: row.brandSlug } } },
        type: { data: { attributes: { slugType: row.typeSlug } } },
        compositeId: row.compositeId
      });
      if (!isProductPath(path)) return [];
      return [
        {
          compositeId: row.compositeId,
          href: productUrl(locale, path),
          name: row.name,
          category: row.category,
          imageUrl: row.imageUrl && replaceS3WithCDN(row.imageUrl),
          price: row.price,
          discount: row.discount ?? null
        }
      ];
    });
  } catch (error) {
    console.error("Companion products could not be loaded", error);
    markDegradedRender();
    return [];
  }
}
