type PriceRange = { min: number; max: number | null } | null;

const SLOT = /\{(min|max)\}/;

export const hasPriceSlots = (sections: readonly { paragraphs: string[] }[]) =>
  sections.some(({ paragraphs }) =>
    paragraphs.some((paragraph) => SLOT.test(paragraph))
  );

// A paragraph quoting the range is dropped when the catalog has no range to quote.
export const fillSectionPrices = <Section extends { paragraphs: string[] }>(
  sections: readonly Section[],
  range: PriceRange
): Section[] => {
  const min = range ? Math.floor(range.min) : null;
  const max = range?.max == null ? null : Math.floor(range.max);
  const filled = (paragraph: string) =>
    min !== null && max !== null && max > min
      ? [
          paragraph
            .replaceAll("{min}", String(min))
            .replaceAll("{max}", String(max))
        ]
      : [];
  return sections
    .map((section) => ({
      ...section,
      paragraphs: section.paragraphs.flatMap((paragraph) =>
        SLOT.test(paragraph) ? filled(paragraph) : [paragraph]
      )
    }))
    .filter(({ paragraphs }) => paragraphs.length > 0);
};
