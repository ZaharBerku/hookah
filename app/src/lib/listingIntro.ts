import { fillSectionPrices, hasPriceSlots } from "@/utils/catalog/textPrices";

type PriceRange = { min: number; max: number | null } | null;

export const listingIntro = async (
  intro: unknown,
  loadRange: () => Promise<PriceRange>
): Promise<string | undefined> => {
  if (
    !Array.isArray(intro) ||
    !intro.length ||
    !intro.every((sentence) => typeof sentence === "string")
  )
    return undefined;
  const sections = [{ paragraphs: intro as string[] }];
  const range = hasPriceSlots(sections) ? await loadRange() : null;
  const text = fillSectionPrices(sections, range)
    .flatMap(({ paragraphs }) => paragraphs)
    .join(" ");
  return text || undefined;
};
