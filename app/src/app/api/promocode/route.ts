import { NextRequest, NextResponse } from "next/server";

import { promoRequest, readPromoQuote } from "@/lib/promoQuote";
import { createRateLimiter } from "@/lib/rateLimit";
import { readLimitedBody } from "@/lib/readLimitedBody";
import { strapiPromoQuote } from "@/lib/strapi";
import { getClientIp } from "@/utils/helpers/getClientIp";

const MAX_BODY_BYTES = 20_000;
const limiter = createRateLimiter({ limit: 30, windowMs: 60_000 });
const json = (body: unknown, status: number, headers = {}) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...headers }
  });
const invalid = () => json({ error: "INVALID_ORDER" }, 400);
const tooLarge = () => json({ error: "PAYLOAD_TOO_LARGE" }, 413);
const unavailable = (status = 502) => json({ error: "UPSTREAM_ERROR" }, status);

export async function POST(request: NextRequest) {
  const limit = limiter.check(await getClientIp());
  if (!limit.allowed)
    return json({ error: "RATE_LIMITED" }, 429, {
      "Retry-After": String(limit.retryAfterSeconds)
    });
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES)
    return tooLarge();
  let input: unknown;
  try {
    const raw = await readLimitedBody(request, MAX_BODY_BYTES);
    if (raw === null) return tooLarge();
    input = JSON.parse(raw);
  } catch {
    return invalid();
  }
  const parsed = promoRequest.safeParse(input);
  if (!parsed.success) return invalid();

  try {
    const response = await strapiPromoQuote(parsed.data);
    if (response.status === 503) return unavailable(503);
    if (response.status === 400) {
      const details = (await response.json())?.error?.details;
      const error = details?.code;
      if (
        error === "INVALID_ORDER" ||
        error === "PROMOCODE_INVALID" ||
        error === "OUT_OF_STOCK"
      ) {
        return json({ error }, 400);
      }
      if (
        error === "PROMOCODE_MIN_AMOUNT" &&
        Number.isFinite(details.minAmount)
      ) {
        return json({ error, minAmount: details.minAmount }, 400);
      }
    }
    if (response.status !== 200) return unavailable();
    const quote = readPromoQuote(await response.json(), parsed.data);
    return quote ? json(quote, 200) : unavailable();
  } catch {
    return unavailable();
  }
}
