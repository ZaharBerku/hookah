import { NextResponse } from "next/server";

import { type Companion, loadCompanionProducts } from "@/lib/companionProducts";
import { loadCompatibleParts } from "@/lib/compatibleParts";
import { isSupportedLocale, parseOdId } from "@/utils/seo/productRoute";

export const dynamic = "force-dynamic";

const MAX_ITEMS = 8;

export async function GET(
  _request: Request,
  { params }: { params: { locale: string; compositeId: string } }
) {
  const { locale, compositeId } = params;
  if (!isSupportedLocale(locale) || parseOdId(compositeId) === undefined) {
    return NextResponse.json({ items: [] }, { status: 400 });
  }
  const lang = locale as "uk" | "ru";
  const [parts, companions] = await Promise.all([
    loadCompatibleParts(compositeId, lang),
    loadCompanionProducts(compositeId, lang)
  ]);
  const candidates: Companion[] = [
    ...parts
      .filter((part) => part.inStock)
      .map(({ compositeId, href, name, imageUrl, price, discount }) => ({
        compositeId,
        href,
        name,
        imageUrl,
        price,
        discount
      })),
    ...companions
  ];
  const seen = new Set<string>();
  const items = candidates
    .filter((item) => !seen.has(item.compositeId) && seen.add(item.compositeId))
    .slice(0, MAX_ITEMS);
  return NextResponse.json(
    { items },
    {
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600"
      }
    }
  );
}
