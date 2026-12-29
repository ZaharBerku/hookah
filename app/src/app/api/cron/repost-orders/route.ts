import { GET_ORDER_BY_DOCUMENT_ID_QUERY } from "@/query/order";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { hasBearerToken } from "@/lib/bearerAuth";
import { deliveryDeps } from "@/lib/orderDelivery";
import { repostOrders } from "@/lib/repostOrders";
import { strapiGraphql } from "@/lib/strapi";
import { telegramConfigured } from "@/lib/telegram";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const STRAPI_TIMEOUT_MS = 5000;
const STRAPI_NOTIFICATION_TIMEOUT_MS = 5000;
const DELIVERY_BUDGET_MS = 58_000;
const DEFAULT_PAUSE_MS = 3200;

const BodySchema = z
  .object({
    ids: z
      .array(z.string().regex(/^[a-z0-9]{1,64}$/))
      .min(1)
      .max(10)
      .refine((ids) => new Set(ids).size === ids.length),
    resolve: z
      .object({
        part: z.number().int().positive(),
        attempt: z.string().regex(/^[a-f0-9]{24}$/),
        messageId: z.number().int().positive().nullable()
      })
      .optional()
  })
  .refine(({ ids, resolve }) => !resolve || ids.length === 1);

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
  const startedAt = Date.now();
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

  const results = await repostOrders(
    body.data.ids,
    {
      loadOrder,
      delivery: deliveryDeps(
        STRAPI_NOTIFICATION_TIMEOUT_MS,
        startedAt + DELIVERY_BUDGET_MS
      ),
      pauseMs: pauseMs(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    },
    body.data.resolve
  );
  return NextResponse.json({ results });
}
