import { getInitialProductList } from "@/lib/productList";
import { loadSubtypeBrands } from "@/lib/subtypes";
import {
  brandsListedUnderSubtypeOnly,
  subtypeSlugs
} from "@/utils/catalog/subtypes";
import { Category } from "@/utils/types";

const listTotal = async (
  locale: "uk" | "ru",
  type: string,
  brand: string,
  subtype?: string
) =>
  (
    await getInitialProductList({
      locale,
      searchParams: {},
      category: Category.ACCESSORY,
      type,
      subtype,
      brandSlug: brand
    })
  )?.pagination?.total;

// The one sub-category that holds every product of a type's brand, when there is such a page.
export async function brandSubtypeHome(
  locale: "uk" | "ru",
  type: string,
  brand: string
): Promise<string | undefined> {
  if (!brandsListedUnderSubtypeOnly(type)) return undefined;
  try {
    const owners: string[] = [];
    await Promise.all(
      subtypeSlugs(type).map(async (subtype) => {
        const rows = await loadSubtypeBrands(locale, type, subtype);
        if (rows?.some((row) => row?.attributes?.slug === brand)) {
          owners.push(subtype);
        }
      })
    );
    if (owners.length !== 1) return undefined;
    const [all, inSubtype] = await Promise.all([
      listTotal(locale, type, brand),
      listTotal(locale, type, brand, owners[0])
    ]);
    return Number.isInteger(all) && all! > 0 && all === inSubtype
      ? owners[0]
      : undefined;
  } catch {
    return undefined;
  }
}
