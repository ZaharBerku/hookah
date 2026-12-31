export const GUIDE_IDS = [
  "water",
  "purge",
  "heat",
  "assembly",
  "draw",
  "bong"
] as const;

export type GuideId = (typeof GUIDE_IDS)[number];

export const isGuideId = (value: unknown): value is GuideId =>
  (GUIDE_IDS as readonly unknown[]).includes(value);
