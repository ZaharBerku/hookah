import { NextResponse } from "next/server";

import { loadFilterFacets, parseFacetRequest } from "@/lib/filterFacets";
import { createRateLimiter } from "@/lib/rateLimit";
import { getClientIp } from "@/utils/helpers/getClientIp";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BODY_BYTES = 8000;
const NO_STORE = { "Cache-Control": "no-store" };
const rateLimiter = createRateLimiter({ limit: 300, windowMs: 10 * 60 * 1000 });

const parseBody = (raw: string) => {
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return null;
  try {
    return parseFacetRequest(JSON.parse(raw));
  } catch {
    return null;
  }
};

export async function POST(request: Request) {
  const limit = rateLimiter.check(await getClientIp());
  if (!limit.allowed) {
    return NextResponse.json(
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
  const declared = Number(request.headers.get("content-length"));
  const facetRequest =
    declared > MAX_BODY_BYTES ? null : parseBody(await request.text());
  if (!facetRequest) {
    return NextResponse.json(
      { facets: null },
      { status: 400, headers: NO_STORE }
    );
  }
  const facets = await loadFilterFacets(facetRequest);
  return NextResponse.json({ facets }, { headers: NO_STORE });
}
