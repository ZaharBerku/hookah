import { NextRequest, NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";

import { ordersPaused } from "@/lib/ordersPaused";
import { sweepUnnotifiedOrders } from "@/lib/placeOrder";
import {
  claimOrderNotification,
  markOrderNotified,
  strapiGraphql
} from "@/lib/strapi";
import { sendTelegramMessages, telegramConfigured } from "@/lib/telegram";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SWEEP_LIMIT = 10;
const SWEEP_CANDIDATES = 20;
const STRAPI_TIMEOUT_MS = 10_000;
const STRAPI_NOTIFICATION_TIMEOUT_MS = 5000;
const SWEEP_START_LIMIT_MS = 35_000;

const digest = (value: string) => createHash("sha256").update(value).digest();

const isAuthorized = (request: NextRequest, secret: string) =>
  timingSafeEqual(
    digest(request.headers.get("authorization") ?? ""),
    digest(`Bearer ${secret}`)
  );

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error(
      "CRON_SECRET is not configured, the scheduled order notification sweep is disabled"
    );
    return NextResponse.json({ error: "NOT_CONFIGURED" }, { status: 503 });
  }
  if (!isAuthorized(request, secret)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  if (ordersPaused()) {
    return NextResponse.json({ ok: true, skipped: "ORDERS_PAUSED" });
  }
  if (!telegramConfigured()) {
    console.error(
      "Telegram is not configured, the scheduled order notification sweep is skipped"
    );
    return NextResponse.json({ ok: true, skipped: "TELEGRAM_NOT_CONFIGURED" });
  }

  const startedAt = Date.now();
  const summary = await sweepUnnotifiedOrders(
    {
      graphql: (query, variables) =>
        strapiGraphql(query, variables, STRAPI_TIMEOUT_MS),
      notify: sendTelegramMessages,
      claimNotification: (orderId) =>
        claimOrderNotification(orderId, STRAPI_NOTIFICATION_TIMEOUT_MS),
      markNotified: (orderId) =>
        markOrderNotified(orderId, STRAPI_NOTIFICATION_TIMEOUT_MS),
      canSweep: () => Date.now() - startedAt < SWEEP_START_LIMIT_MS
    },
    { limit: SWEEP_LIMIT, candidates: SWEEP_CANDIDATES }
  );
  if (!summary) {
    return NextResponse.json({ error: "UPSTREAM_ERROR" }, { status: 502 });
  }
  return NextResponse.json(
    { ok: summary.failed === 0, ...summary },
    { status: summary.failed ? 502 : 200 }
  );
}
