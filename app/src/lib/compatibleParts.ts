import { gql } from "@apollo/client";

import { addPageTags, productPageTag } from "@/lib/catalogRead";
import { markDegradedRender } from "@/lib/degradedRender";
import { cachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { getProductPath } from "@/utils/seo/productPath";
import { isProductPath, productUrl } from "@/utils/seo/productRoute";

const query = gql`
  query GetCompatibleParts($compositeId: String!, $locale: I18NLocaleCode!) {
    compatibleParts(compositeId: $compositeId, locale: $locale) {
      name
      fit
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

interface Part {
  name: string;
  fit: string;
  inStock: boolean;
  imageUrl: string | null;
  compositeId: string;
  category: string;
  brandSlug: string;
  typeSlug?: string;
  price: number;
  discount?: number | null;
}

export async function loadCompatibleParts(
  compositeId: string,
  locale: "uk" | "ru",
  { onPage = false }: { onPage?: boolean } = {}
) {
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
      "Compatible parts timed out"
    );
    const rows = data.compatibleParts as Part[];
    // A publication of a listed product replaces the pages that show it.
    addPageTags(rows.map(({ compositeId }) => productPageTag(compositeId)));
    return rows.flatMap((part) => {
      const path = getProductPath({
        category: { data: { attributes: { name: part.category } } },
        brand: { data: { attributes: { slug: part.brandSlug } } },
        type: { data: { attributes: { slugType: part.typeSlug } } },
        compositeId: part.compositeId
      });
      if (!isProductPath(path) || path[0] === "tobacco") return [];
      return [
        {
          compositeId: part.compositeId,
          href: productUrl(locale, path),
          name: part.name,
          category: part.category,
          fit: part.fit,
          inStock: part.inStock,
          imageUrl: part.imageUrl && replaceS3WithCDN(part.imageUrl),
          price: part.price,
          discount: part.discount ?? null
        }
      ];
    });
  } catch (error) {
    console.error("Compatible parts could not be loaded", error);
    markDegradedRender();
    return [];
  }
}
