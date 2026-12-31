import { type NextRequest, NextResponse } from "next/server";

import {
  accountError,
  accountOperation,
  privateJson,
  readAccountInput
} from "@/lib/accountApi";
import {
  customerQuote,
  matchesCart,
  quoteInput,
  type QuoteInput
} from "@/lib/customerQuote";
import { orderPortalEnabled } from "@/lib/strapi";

export function POST(request: NextRequest) {
  if (!orderPortalEnabled()) return accountError(404);
  let lines: QuoteInput["lines"];
  return accountOperation(request, "quote", {
    input: async (request) => {
      const raw = await readAccountInput(request, 20_000);
      if (raw instanceof NextResponse) return raw;
      const parsed = quoteInput.safeParse(raw);
      if (!parsed.success) return accountError(400, "INVALID_INPUT");
      lines = parsed.data.lines;
      return parsed.data;
    },
    errors: [
      "SESSION_CHANGED",
      "INVALID_INPUT",
      "RATE_LIMITED",
      "OUT_OF_STOCK",
      "PROMOCODE_INVALID",
      "PROMOCODE_MIN_AMOUNT"
    ],
    present: (body) => {
      const quote = customerQuote.parse(body);
      return matchesCart(quote, lines) ? privateJson(quote) : accountError(503);
    }
  });
}
