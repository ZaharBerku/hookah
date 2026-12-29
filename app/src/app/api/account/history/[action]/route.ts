import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  accountError,
  accountFields,
  accountOperation,
  privateJson
} from "@/lib/accountApi";
import { orderSession } from "@/lib/orderSession";
import { orderPortalEnabled } from "@/lib/strapi";

const card = z.object({
  ref: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  number: z.number().int().positive(),
  createdAt: z.string().datetime().nullable()
});
const history = z.object({
  phoneRevision: z.number().int().nonnegative(),
  orders: z.array(card),
  eligible: z.array(card)
});
const accepted = z.object({ accepted: z.literal(true) });

export async function POST(
  request: NextRequest,
  props: { params: Promise<{ action: string }> }
) {
  const { action } = await props.params;
  if (!orderPortalEnabled() || !["read", "request", "attach"].includes(action))
    return accountError(404);
  const attach = action === "attach";
  return accountOperation(request, "history/" + action, {
    input: accountFields(
      attach ? ["sessionVersion", "phoneRevision", "refs"] : ["sessionVersion"],
      attach ? 128 * 1024 : 512
    ),
    guestDigest:
      action === "request" ? undefined : orderSession(request)?.sessionDigest,
    errors: [
      "INVALID_INPUT",
      "SESSION_CHANGED",
      "HISTORY_CHANGED",
      "RATE_LIMITED"
    ],
    present(body) {
      const result = (action === "read" ? history : accepted).safeParse(body);
      return result.success ? privateJson(result.data) : accountError(503);
    }
  });
}
