import type { NextRequest } from "next/server";

import { createCarrierAnswer } from "@/lib/carrierAnswer";
import { TYPES_CACHE, parseWarehouseTypes } from "@/lib/carrierLookup";

const answer = createCarrierAnswer(TYPES_CACHE);

export async function GET(request: NextRequest) {
  return answer(parseWarehouseTypes(new URL(request.url).searchParams));
}
