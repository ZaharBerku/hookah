import { renderSitemapXml } from "@/utils/seo/sitemapXml";

import sitemapEntries from "../sitemapEntries";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  return new Response(renderSitemapXml(await sitemapEntries()), {
    headers: {
      "Content-Type": "application/xml",
      "Cache-Control": "public, max-age=0, must-revalidate"
    }
  });
}
