import type { Companion } from "@/lib/companionProducts";
import { selectCompanions } from "@/lib/companionSelection";

export function pickStripItems(
  items: Companion[],
  cartIds: string[],
  selfId: string,
  limit = 4
): Companion[] {
  return selectCompanions(items, [...cartIds, selfId], limit);
}

const isCompanion = (value: any): value is Companion =>
  !!value &&
  typeof value.compositeId === "string" &&
  typeof value.href === "string" &&
  typeof value.name === "string" &&
  typeof value.price === "number";

export async function fetchStripItems(
  locale: string,
  compositeId: string,
  signal?: AbortSignal
): Promise<Companion[]> {
  try {
    const response = await fetch(
      `/api/companions/${encodeURIComponent(locale)}/${encodeURIComponent(compositeId)}`,
      { signal }
    );
    if (!response.ok) return [];
    const { items } = await response.json();
    return Array.isArray(items) ? items.filter(isCompanion) : [];
  } catch {
    return [];
  }
}
