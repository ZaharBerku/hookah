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

// Mirrors how rc-slider rounds a controlled value to its step.
const alignedPrice = (value: number, min: number, max: number) => {
  const step = priceStep(min, max);
  const stepped = min + Math.round((value - min) / step) * step;
  return [stepped, min, max]
    .filter((candidate) => candidate <= max)
    .reduce((closest, candidate) =>
      Math.abs(value - candidate) <= Math.abs(value - closest)
        ? candidate
        : closest
    );
};

// rc-slider reports both handles rounded to the step. The one nobody moved keeps its typed price.
export const keepUnmovedPrice = (
  next: readonly number[],
  current: PriceRange,
  min: number,
  max: number
): PriceRange => {
  const [from, to] = next.map((value, index) =>
    value === alignedPrice(current[index], min, max) ? current[index] : value
  );
  return from <= to ? [from, to] : [next[0], next[1]];
};

export const priceDigits = (raw: string) =>
  raw.replace(/\D/g, "").slice(0, MAX_DIGITS);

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
