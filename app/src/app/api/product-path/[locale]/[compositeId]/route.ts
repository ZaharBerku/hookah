import { NextResponse } from "next/server";

import { findProductRoute } from "@/lib/productRoute";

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
    const { path, confirmed } = await findProductRoute(
      locale,
      compositeId,
      request.signal
    );
    return NextResponse.json({ path: path ?? null, confirmed });
  } catch {
    if (!request.signal.aborted) console.error("Product path lookup failed");
    return NextResponse.json({ path: null }, { status: 503 });
  }
}
