import { getCategoryPriceRange } from "@/lib/categoryPrice";
import {
  type TypeTextSection,
  typeTextSections
} from "@/utils/catalog/listingType";
import { fillSectionPrices, hasPriceSlots } from "@/utils/catalog/textPrices";

export async function listingTypeSections(
  entry: Record<string, unknown> | undefined,
  category: string,
  type: string
): Promise<TypeTextSection[]> {
  const sections = typeTextSections(entry);
  if (!sections) return [];
  const range = hasPriceSlots(sections)
    ? await getCategoryPriceRange(category, undefined, type)
    : null;
  return fillSectionPrices(sections, range);
}
