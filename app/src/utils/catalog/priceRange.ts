export type PriceRange = [number, number];

export interface PriceText {
  from: string;
  to: string;
}

const STEPS = [500, 100, 50, 10, 5];
const MAX_DIGITS = 7;

export const priceStep = (min: number, max: number) =>
  STEPS.find((step) => step <= (max - min) / 100) ?? 1;

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

export const shownPriceRange = (
  value: readonly number[] | undefined,
  min: number,
  max: number
): PriceRange => {
  const [from = min, to = max] = [...(value ?? [])].sort((a, b) => a - b);
  return [clamp(from, min, max), clamp(to, min, max)];
};

// rc-slider rounds its handles to the step, except at a mark, so typed prices become hidden marks.
export const typedPriceMarks = (range: PriceRange, min: number, max: number) =>
  Object.fromEntries(
    range
      .filter((price) => (price - min) % priceStep(min, max) && price < max)
      .map((price) => [price, { label: " ", style: { display: "none" } }])
  );

// A pasted "₴123,45" is 123 hryvnias: one or two last digits after a comma or a dot are kopecks.
export const priceDigits = (raw: string) =>
  raw
    .replace(/[.,]\d{1,2}(?=\D*$)/, "")
    .replace(/\D/g, "")
    .slice(0, MAX_DIGITS);

export const parsePriceText = (
  { from, to }: PriceText,
  min: number,
  max: number
): PriceRange =>
  shownPriceRange([Number(from) || min, Number(to) || max], min, max);

export const priceText = (
  [from, to]: PriceRange,
  min: number,
  max: number
): PriceText => ({
  from: from > min ? String(from) : "",
  to: to < max ? String(to) : ""
});
