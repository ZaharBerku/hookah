import { NextResponse } from "next/server";

import { findProductPath } from "@/lib/productRoute";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: { locale: string; compositeId: string } }
) {
  const { locale, compositeId } = params;
  if (locale !== "uk" && locale !== "ru") {
    return NextResponse.json({ path: null }, { status: 404 });
  }
  try {
    const path = await findProductPath(locale, compositeId);
    return NextResponse.json({ path: path ?? null });
  } catch {
    console.error("Product path lookup unavailable");
    return NextResponse.json(
      { path: null },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" }
      }
    );
  }
}
