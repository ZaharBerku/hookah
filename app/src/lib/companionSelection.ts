import type { Companion } from "@/lib/companionProducts";

export function selectCompanions(
  items: Companion[],
  exclude: string[],
  limit = 4
): Companion[] {
  const excluded = new Set(exclude);
  return items
    .filter((item) => !excluded.has(item.compositeId))
    .slice(0, limit);
}
