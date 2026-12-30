import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import {
  accountError,
  accountFields,
  accountOperation,
  privateJson,
  readAccountInput
} from "@/lib/accountApi";
import { orderSession } from "@/lib/orderSession";
import { orderPortalEnabled } from "@/lib/strapi";

const card = z.object({
  ref: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  number: z.number().int().positive(),
  createdAt: z.string().datetime().nullable()
});
const history = z.object({
  claimsEnabled: z.boolean().default(false),
  phoneRevision: z.number().int().nonnegative(),
  orders: z.array(card),
  eligible: z.array(card).default([])
});
const accepted = z.object({ accepted: z.literal(true) });
const read = z
  .object({
    sessionVersion: z.string().min(1).max(100),
    eligibleOnly: z.literal(true).optional()
  })
  .strict();

export async function POST(
  request: NextRequest,
  props: { params: Promise<{ action: string }> }
) {
  const { action } = await props.params;
  if (!orderPortalEnabled() || !["read", "request", "attach"].includes(action))
    return accountError(404);
  const attach = action === "attach";
  let eligibleOnly = false;
  return accountOperation(request, "history/" + action, {
    async input(request) {
      if (action === "read") {
        const raw = await readAccountInput(request, 512);
        if (raw instanceof NextResponse) return raw;
        const input = read.safeParse(raw);
        if (!input.success) return accountError(400, "INVALID_INPUT");
        eligibleOnly = Boolean(input.data.eligibleOnly);
        return input.data;
      }
      const input = await accountFields(
        attach
          ? ["sessionVersion", "phoneRevision", "refs"]
          : ["sessionVersion"],
        attach ? 128 * 1024 : 512
      )(request);
      // Older CMS versions reject unknown fields before granting history.
      return input instanceof NextResponse
        ? input
        : { ...input, claimsVersion: 1 };
    },
    guestDigest:
      action === "request" ? undefined : orderSession(request)?.sessionDigest,
    errors: [
      "INVALID_INPUT",
      "SESSION_CHANGED",
      "HISTORY_CHANGED",
      "CLAIMS_PAUSED",
      "RATE_LIMITED"
    ],
    present(body) {
      if (action !== "read") {
        const result = accepted.safeParse(body);
        return result.success ? privateJson(result.data) : accountError(503);
      }
      const result = history.safeParse(body);
      if (!result.success) return accountError(503);
      const data = result.data;
      return privateJson({
        ...data,
        orders: eligibleOnly ? [] : data.orders,
        eligible: data.claimsEnabled ? data.eligible : []
      });
    }
  });
}
