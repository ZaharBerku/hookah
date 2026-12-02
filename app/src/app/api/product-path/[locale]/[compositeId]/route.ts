import { NextResponse } from "next/server";

import { findProductPath } from "@/lib/productRoute";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: { locale: string; compositeId: string } }
) {
  if (!["uk", "ru"].includes(params.locale)) {
    return NextResponse.json({ path: null }, { status: 404 });
  }
  const path = await findProductPath(params.locale, params.compositeId);
  return NextResponse.json({ path: path ?? null });
}
