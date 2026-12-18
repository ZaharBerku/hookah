import { NextResponse } from "next/server";

import { type Companion, loadCompanionProducts } from "@/lib/companionProducts";
import { loadCompatibleParts } from "@/lib/compatibleParts";
import { createRateLimiter } from "@/lib/rateLimit";
import { getClientIp } from "@/utils/helpers/getClientIp";
import { isSupportedLocale, parseOdId } from "@/utils/seo/productRoute";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_ITEMS = 8;
const rateLimiter = createRateLimiter({ limit: 60, windowMs: 10 * 60 * 1000 });

export async function GET(
  _request: Request,
  props: { params: Promise<{ locale: string; compositeId: string }> }
) {
  const params = await props.params;
  const { locale, compositeId } = params;
  const sourceOdId = parseOdId(compositeId);
  if (!isSupportedLocale(locale) || sourceOdId === undefined) {
    return NextResponse.json({ items: [] }, { status: 400 });
  }
  const limit = rateLimiter.check(await getClientIp());
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      {
        status: 429,
        headers: { "Retry-After": String(limit.retryAfterSeconds) }
      }
    );
  }
  const lang = locale as "uk" | "ru";
  const [parts, companions] = await Promise.all([
    loadCompatibleParts(compositeId, lang),
    loadCompanionProducts(compositeId, lang)
  ]);
  const candidates: Companion[] = [
    ...parts
      .filter((part) => part.inStock)
      .map(
        ({ compositeId, href, name, category, imageUrl, price, discount }) => ({
          compositeId,
          href,
          name,
          category,
          imageUrl,
          price,
          discount
        })
      ),
    ...companions
  ];
  const seen = new Set<string>();
  const items = candidates
    .filter(
      (item) =>
        item.price > 0 &&
        parseOdId(item.compositeId) !== sourceOdId &&
        !seen.has(item.compositeId) &&
        seen.add(item.compositeId)
    )
    .slice(0, MAX_ITEMS);
  return NextResponse.json(
    { items },
    {
      headers: {
        "Cache-Control": items.length
          ? "public, s-maxage=300, stale-while-revalidate=600"
          : "no-store"
      }
    }
  );
}
