import { ipAddress } from "@vercel/functions";
import { type NextRequest, NextResponse } from "next/server";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import {
  accountApi,
  accountEnabled,
  accountError,
  privateJson,
  readAccountInput,
  validAccountWrite
} from "@/lib/accountApi";
import { sessionDigest } from "@/lib/accountSession";
import { orderReadError } from "@/lib/orderPortal";
import { reference } from "@/lib/orderView";
import {
  deliveryPreview,
  resolveOrderDelivery
} from "@/lib/resolveOrderDelivery";
import { orderPortalEnabled, strapiOrderPortal } from "@/lib/strapi";

const source = z.object({
  ref: reference,
  sessionVersion: z.string().min(1).max(100)
});
const input = source
  .extend({ kind: z.literal("preview") })
  .strict()
  .or(
    source
      .extend({ kind: z.literal("save"), preview: deliveryPreview })
      .strict()
  );

export async function POST(request: NextRequest) {
  if (!accountEnabled() || !orderPortalEnabled()) return accountError(404);
  if (!validAccountWrite(request)) return accountError(403, "FORBIDDEN");
  const customerSessionDigest = sessionDigest(request);
  if (!customerSessionDigest) return accountError(401, "SIGNED_OUT");
  const raw = await readAccountInput(request, 4096).catch(() => null);
  if (raw instanceof NextResponse) return raw;
  const parsed = input.safeParse(raw);
  if (!parsed.success) return accountError(400, "INVALID_INPUT");
  const { sessionVersion, ref } = parsed.data;
  try {
    const read = () =>
      strapiOrderPortal("query", {
        kind: "delivery",
        ref,
        sessionVersion,
        customerSessionDigest,
        ip: ipAddress(request) ?? "127.0.0.1"
      });
    const order = await read();
    if (!order.ok)
      return orderReadError(order.status, await order.json().catch(() => null));
    const preview = await resolveOrderDelivery(await order.json());
    if (!preview) return accountError(409, "INVALID_DELIVERY");
    if (parsed.data.kind === "preview") {
      const current = await read();
      if (!current.ok)
        return orderReadError(
          current.status,
          await current.json().catch(() => null)
        );
      const { version, profileRevision } = await current.json();
      if (
        version !== preview.version ||
        profileRevision !== preview.profileRevision
      )
        return accountError(409, "STALE_ORDER");
      return privateJson(preview);
    }
    if (!isDeepStrictEqual(parsed.data.preview, preview))
      return accountError(409, "STALE_ORDER");
    const result = await accountApi(request, "profile/update", {
      sessionVersion,
      expectedRevision: preview.profileRevision,
      patch: { defaultDelivery: preview.delivery },
      fromOrder: { ref, version: preview.version }
    });
    if (!result.ok) return accountError(result.status, "SAVE_FAILED");
    return privateJson({ saved: true });
  } catch {
    return accountError(503);
  }
}
