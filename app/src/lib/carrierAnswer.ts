import { NextResponse } from "next/server";

import { type CarrierLookup, carrierBody } from "@/lib/carrierLookup";
import { carrierEndpoint } from "@/lib/deliveryEstimate";
import { createRateLimiter } from "@/lib/rateLimit";
import { env } from "@/utils/config";
import { getClientIp } from "@/utils/helpers/getClientIp";

const CARRIER_TIMEOUT_MS = 6000;
const NO_STORE = { "Cache-Control": "no-store" };

export const invalidLookup = () =>
  NextResponse.json(
    { error: "Invalid request" },
    { status: 400, headers: NO_STORE }
  );

export const createCarrierAnswer = (cacheControl: string) => {
  const rateLimiter = createRateLimiter({
    limit: 120,
    windowMs: 10 * 60 * 1000
  });

  return async (lookup: CarrierLookup, cache = cacheControl) => {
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

    // Log no error text: it can repeat the request body, which holds the key.
    try {
      const response = await fetch(carrierEndpoint(env.NOVA_API), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(carrierBody(lookup, env.NOVA_API_KEY)),
        cache: "no-store",
        signal: AbortSignal.timeout(CARRIER_TIMEOUT_MS)
      });
      const answer = response.ok ? await response.json() : null;
      // The carrier reports its own failures with status 200.
      if (answer?.success === true) {
        return NextResponse.json(answer, {
          headers: { "Cache-Control": cache }
        });
      }
      console.error(
        "Carrier lookup refused:",
        lookup.method,
        response.status,
        answer?.errorCodes
      );
    } catch (error) {
      console.error(
        "Carrier lookup failed:",
        lookup.method,
        error instanceof Error ? error.name : "unknown"
      );
    }
    return NextResponse.json(
      { error: "Carrier unavailable" },
      { status: 502, headers: NO_STORE }
    );
  };
};
