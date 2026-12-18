import { NextResponse } from "next/server";

import { findArticleRedirect } from "@/lib/articles";
import { isArticleSlug } from "@/utils/seo/articleRoute";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET(
  request: Request,
  props: { params: Promise<{ locale: string; slug: string }> }
) {
  const params = await props.params;
  const { locale, slug } = params;
  if ((locale !== "uk" && locale !== "ru") || !isArticleSlug(slug)) {
    return NextResponse.json({ path: null }, { status: 404 });
  }
  try {
    return NextResponse.json({
      path: await findArticleRedirect(locale, slug, request.signal)
    });
  } catch (error) {
    if (!request.signal.aborted) throw error;
    return NextResponse.json(
      { path: null },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
