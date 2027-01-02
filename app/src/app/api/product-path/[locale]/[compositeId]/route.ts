import { NextResponse } from "next/server";

import { findProductRoute } from "@/lib/productRoute";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(
  request: Request,
  props: { params: Promise<{ locale: string; compositeId: string }> }
) {
  const params = await props.params;
  const { locale, compositeId } = params;
  if (locale !== "uk" && locale !== "ru") {
    return NextResponse.json({ path: null }, { status: 404 });
  }
  const { searchParams } = new URL(request.url);
  const storedOnly = searchParams.has("stored");
  try {
    const { path, current, retired } = await findProductRoute(
      locale,
      compositeId,
      {
        signal: request.signal,
        fresh: searchParams.has("fresh"),
        verifyRetirement: searchParams.has("retirement"),
        storedOnly
      }
    );
    return NextResponse.json({ path: path ?? null, current, retired });
  } catch {
    if (storedOnly) {
      return new NextResponse(null, {
        status: 204,
        headers: { "Cache-Control": "no-store" }
      });
    }
    if (!request.signal.aborted) console.error("Product path lookup failed");
    return NextResponse.json(
      { path: null },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
