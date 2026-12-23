import { NextResponse } from "next/server";

import { locationFromHeaders } from "@/lib/carrierLookup";

export const dynamic = "force-dynamic";

const PRIVATE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const location = locationFromHeaders(request.headers);
  return location
    ? NextResponse.json(location, { headers: PRIVATE })
    : NextResponse.json(
        { error: "Location unknown" },
        { status: 404, headers: PRIVATE }
      );
}
