import { fetchMerchantFeedProducts } from "@/lib/catalogProducts";
import {
  buildMerchantFeedItems,
  renderMerchantFeed
} from "@/utils/seo/merchantFeed";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const READ_TIMEOUT_MS = 50_000;
// A short stale window keeps a once-a-day fetch from getting a day-old copy.
const CDN_MAX_AGE_SECONDS = 3600;
const CDN_STALE_SECONDS = 600;

export async function GET() {
  try {
    const rows = await fetchMerchantFeedProducts(
      AbortSignal.timeout(READ_TIMEOUT_MS)
    );
    const items = buildMerchantFeedItems(
      rows.map(({ attributes }) => attributes)
    );
    if (!items.length) throw new Error("The merchant feed has no products");
    return new Response(renderMerchantFeed(items), {
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": `public, max-age=0, s-maxage=${CDN_MAX_AGE_SECONDS}, stale-while-revalidate=${CDN_STALE_SECONDS}`
      }
    });
  } catch (error) {
    console.error("Merchant feed failed", error);
    return new Response("The product feed is temporarily unavailable", {
      status: 503,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "Retry-After": "600"
      }
    });
  }
}
