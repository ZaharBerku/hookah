import { createRateLimiter } from "@/lib/rateLimit";
import { getClientIp } from "@/utils/helpers/getClientIp";
import { renderSitemapXml } from "@/utils/seo/sitemapXml";

import sitemapEntries from "../sitemapEntries";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MEMO_MS = 60_000;
const NO_STORE = { "Cache-Control": "no-store" };

const rateLimiter = createRateLimiter({ limit: 30, windowMs: 10 * 60 * 1000 });
let memo: { xml: string; expiresAt: number } | undefined;
let building: Promise<string> | undefined;

const buildXml = async () => {
  try {
    const xml = renderSitemapXml(await sitemapEntries());
    memo = { xml, expiresAt: Date.now() + MEMO_MS };
    return xml;
  } catch (error) {
    console.error("Sitemap build failed:", error);
    if (memo) return memo.xml;
    throw error;
  }
};

const sitemapXml = async () => {
  if (memo && memo.expiresAt > Date.now()) return memo.xml;
  building ??= buildXml().finally(() => {
    building = undefined;
  });
  return building;
};

export async function GET(request: Request) {
  // Every query string is its own CDN key, so it would reach the function each time.
  if (new URL(request.url).search) {
    return Response.json(
      { error: "Invalid request" },
      { status: 400, headers: NO_STORE }
    );
  }
  const limit = rateLimiter.check(await getClientIp());
  if (!limit.allowed) {
    return Response.json(
      { error: "Too many requests" },
      {
        status: 429,
        headers: {
          ...NO_STORE,
          "Retry-After": String(limit.retryAfterSeconds)
        }
      }
    );
  }
  try {
    return new Response(await sitemapXml(), {
      headers: {
        "Content-Type": "application/xml",
        "Cache-Control": "public, max-age=0, must-revalidate",
        "CDN-Cache-Control":
          "public, s-maxage=300, stale-while-revalidate=86400"
      }
    });
  } catch {
    return new Response(null, { status: 500, headers: NO_STORE });
  }
}
