import { NextRequest, NextResponse } from "next/server";

import { hasBearerToken } from "@/lib/bearerAuth";
import { refreshCatalog } from "@/lib/catalogCache";

export const dynamic = "force-dynamic";

const REPEAT_WINDOW_MS = 2000;
let lastRefresh: { at: number; revalidatedAt: string } | null = null;

export async function POST(request: NextRequest) {
  const secret = process.env.REVALIDATE_SECRET;
  if (!secret) {
    console.error(
      "REVALIDATE_SECRET is not configured, on-demand storefront refresh is disabled"
    );
    return NextResponse.json({ error: "NOT_CONFIGURED" }, { status: 503 });
  }
  if (!hasBearerToken(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  const now = Date.now();
  if (!lastRefresh || now - lastRefresh.at >= REPEAT_WINDOW_MS) {
    refreshCatalog();
    lastRefresh = { at: now, revalidatedAt: new Date(now).toISOString() };
  }
  return NextResponse.json({
    ok: true,
    revalidatedAt: lastRefresh.revalidatedAt
  });
}
