import { renderSitemapXml } from "@/utils/seo/sitemapXml";

import sitemapEntries from "../sitemapEntries";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  try {
    return new Response(renderSitemapXml(await sitemapEntries()), {
      headers: {
        "Content-Type": "application/xml",
        "Cache-Control": "public, max-age=0, must-revalidate",
        "CDN-Cache-Control":
          "public, s-maxage=300, stale-while-revalidate=86400"
      }
    });
  } catch (error) {
    console.error("Sitemap build failed:", error);
    return new Response(null, {
      status: 500,
      headers: { "Cache-Control": "no-store" }
    });
  }
}
