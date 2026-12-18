import { brandSubtypeHome } from "@/lib/brandSubtypeHome";
import { brandsListedUnderSubtypeOnly } from "@/utils/catalog/subtypes";

type BrandLink = { name: string; href: string };

const TYPE_BRAND = /^\/(?:uk|ru)\/accessory\/([^/]+)\/([^/]+)$/;

// A bowl brand link points at the material page its type page names as canonical.
export const articleBrandHomes = (
  locale: "uk" | "ru",
  links: BrandLink[]
): Promise<BrandLink[]> =>
  Promise.all(
    links.map(async (link) => {
      const [, type, brand] = link.href.match(TYPE_BRAND) ?? [];
      if (!type || !brandsListedUnderSubtypeOnly(type)) return link;
      const subtype = await brandSubtypeHome(locale, type, brand);
      return subtype
        ? { ...link, href: `/${locale}/accessory/${type}/${subtype}/${brand}` }
        : link;
    })
  );
