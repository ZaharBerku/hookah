import { NextResponse } from "next/server";

import { findProductPath } from "@/lib/productRoute";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(
  request: Request,
  { params }: { params: { locale: string; compositeId: string } }
) {
  const { locale, compositeId } = params;
  if (locale !== "uk" && locale !== "ru") {
    return NextResponse.json({ path: null }, { status: 404 });
  }
  try {
    const path = await findProductPath(locale, compositeId, request.signal);
    return NextResponse.json({ path: path ?? null });
  } catch {
    if (!request.signal.aborted) console.error("Product path lookup failed");
    return NextResponse.json({ path: null }, { status: 503 });
  }
}
