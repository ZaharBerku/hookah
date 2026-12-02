import { NextResponse } from "next/server";

import { findArticleRedirect } from "@/lib/articles";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: { locale: string; slug: string } }
) {
  const { locale, slug } = params;
  if (locale !== "uk" && locale !== "ru") {
    return NextResponse.json({ path: null }, { status: 404 });
  }
  return NextResponse.json({ path: await findArticleRedirect(locale, slug) });
}
