import type { NextRequest } from "next/server";

import { createCarrierAnswer, invalidLookup } from "@/lib/carrierAnswer";
import { LOOKUP_CACHE, parseCarrierLookup } from "@/lib/carrierLookup";
import { readLimitedBody } from "@/lib/readLimitedBody";

const answer = createCarrierAnswer(LOOKUP_CACHE);

export async function GET(request: NextRequest) {
  const lookup = parseCarrierLookup(new URL(request.url).searchParams);
  return lookup.ok ? answer(lookup.request) : invalidLookup();
}

export async function POST(request: NextRequest) {
  if (
    !request.headers.get("content-type")?.startsWith("application/json") ||
    new URL(request.url).search
  )
    return invalidLookup();
  try {
    const input = JSON.parse((await readLimitedBody(request, 1024)) ?? "");
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      !Object.values(input).every((value) => typeof value === "string")
    )
      return invalidLookup();
    const lookup = parseCarrierLookup(new URLSearchParams(input));
    return lookup.ok
      ? answer(lookup.request, "private, no-store")
      : invalidLookup();
  } catch {
    return invalidLookup();
  }
}
