import { NextRequest, NextResponse } from "next/server";

import { createRateLimiter } from "@/lib/rateLimit";
import { readLimitedBody } from "@/lib/readLimitedBody";
import { type ReviewInput, submitReview } from "@/lib/submitReview";
import { getClientIp } from "@/utils/helpers/getClientIp";

export const maxDuration = 15;

const STRAPI_URL = process.env.STRAPI_URL || "http://127.0.0.1:1337";
const REVIEWS_PATH = "/api/storefront/reviews";
const MAX_BODY_BYTES = 5000;
const CMS_TIMEOUT_MS = 10_000;
const reviewRateLimiter = createRateLimiter({
  limit: 5,
  windowMs: 60 * 60 * 1000
});

const sendToCms = async (input: ReviewInput) => {
  const secret = process.env.REVALIDATE_SECRET;
  if (!secret) throw new Error("REVALIDATE_SECRET is not set");
  const response = await fetch(`${STRAPI_URL}${REVIEWS_PATH}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${secret}`,
      "content-type": "application/json"
    },
    body: JSON.stringify(input),
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(CMS_TIMEOUT_MS)
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
};

export async function POST(request: NextRequest) {
  const declaredLength = Number(request.headers.get("content-length"));
  const rawBody =
    declaredLength > MAX_BODY_BYTES
      ? null
      : await readLimitedBody(request, MAX_BODY_BYTES);
  const clientIp = await getClientIp();
  const { status, body, headers } = await submitReview(rawBody, {
    send: sendToCms,
    rateLimit: () => reviewRateLimiter.check(clientIp)
  });
  return NextResponse.json(body, { status, headers });
}
