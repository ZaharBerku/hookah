import type { NextRequest } from "next/server";

import { createCarrierAnswer, invalidLookup } from "@/lib/carrierAnswer";
import { LOOKUP_CACHE, parseCarrierLookup } from "@/lib/carrierLookup";

const answer = createCarrierAnswer(LOOKUP_CACHE);

export async function GET(request: NextRequest) {
  const lookup = parseCarrierLookup(new URL(request.url).searchParams);
  return lookup.ok ? answer(lookup.request) : invalidLookup();
}
