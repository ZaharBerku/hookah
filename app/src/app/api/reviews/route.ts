import { NextRequest, NextResponse } from "next/server";

import { createRateLimiter } from "@/lib/rateLimit";
import { type ReviewInput, submitReview } from "@/lib/submitReview";
import { getClientIp } from "@/utils/helpers/getClientIp";

const STRAPI_URL = process.env.STRAPI_URL || "http://127.0.0.1:1337";
const REVIEWS_PATH = "/api/storefront/reviews";
const MAX_BODY_BYTES = 5000;
const CMS_TIMEOUT_MS = 5000;
const reviewRateLimiter = createRateLimiter({
  limit: 5,
  windowMs: 60 * 60 * 1000
});

const readLimitedBody = async (request: NextRequest, maxBytes: number) => {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
};

const sendToCms = async (input: ReviewInput) => {
  const response = await fetch(`${STRAPI_URL}${REVIEWS_PATH}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.REVALIDATE_SECRET ?? ""}`,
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
