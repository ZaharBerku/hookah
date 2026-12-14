import { GET_ORDER_BY_DOCUMENT_ID_QUERY } from "@/query/order";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { hasBearerToken } from "@/lib/bearerAuth";
import { repostOrders } from "@/lib/repostOrders";
import { markOrderNotified, strapiGraphql } from "@/lib/strapi";
import { sendTelegramMessages, telegramConfigured } from "@/lib/telegram";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const STRAPI_TIMEOUT_MS = 10_000;
const STRAPI_MARK_TIMEOUT_MS = 5000;
const DEFAULT_PAUSE_MS = 3200;

const BodySchema = z.object({
  ids: z
    .array(z.string().regex(/^[a-z0-9]{1,64}$/))
    .min(1)
    .max(10)
    .refine((ids) => new Set(ids).size === ids.length)
});

const pauseMs = () => {
  const configured = Number(process.env.REPOST_PAUSE_MS);
  return process.env.REPOST_PAUSE_MS && configured >= 0
    ? configured
    : DEFAULT_PAUSE_MS;
};

const loadOrder = async (documentId: string) => {
  const response = await strapiGraphql(
    GET_ORDER_BY_DOCUMENT_ID_QUERY,
    { documentId },
    STRAPI_TIMEOUT_MS
  );
  const found = response.data?.orders?.data;
  if (response.errors?.length || !Array.isArray(found)) {
    throw new Error("Order lookup failed");
  }
  return found[0] ?? null;
};

export async function POST(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("CRON_SECRET is not configured, order reposting is disabled");
    return NextResponse.json({ error: "NOT_CONFIGURED" }, { status: 503 });
  }
  if (!hasBearerToken(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  if (!telegramConfigured()) {
    console.error("Telegram is not configured, order reposting is disabled");
    return NextResponse.json(
      { error: "TELEGRAM_NOT_CONFIGURED" },
      { status: 503 }
    );
  }

  const body = BodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  }

  const results = await repostOrders(body.data.ids, {
    loadOrder,
    send: sendTelegramMessages,
    markPosted: (orderId, posts) =>
      markOrderNotified(orderId, posts, STRAPI_MARK_TIMEOUT_MS),
    pauseMs: pauseMs(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now
  });
  return NextResponse.json({ results });
}
