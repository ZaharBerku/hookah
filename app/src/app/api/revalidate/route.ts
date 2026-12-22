import { NextRequest, NextResponse } from "next/server";

import { hasBearerToken } from "@/lib/bearerAuth";
import {
  type PublishRequest,
  publishCatalogChange,
  publishErrorCode
} from "@/lib/catalogPublish";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BODY_BYTES = 64_000;

const causesOf = (error: unknown) => {
  const causes: string[] = [];
  for (
    let cause = (error as { cause?: unknown })?.cause;
    cause && causes.length < 4;
    cause = (cause as { cause?: unknown }).cause
  ) {
    causes.push(cause instanceof Error ? cause.message : String(cause));
  }
  return causes;
};

// An empty, unreadable or unknown body keeps the original meaning: refresh everything.
const readRequest = async (request: NextRequest): Promise<PublishRequest> => {
  let text = "";
  try {
    text = await request.text();
  } catch {
    return { all: true };
  }
  if (!text.trim() || text.length > MAX_BODY_BYTES) return { all: true };
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    return { all: true };
  }
  if (!body || typeof body !== "object") return { all: true };
  const revision =
    Number.isInteger(body.revision) && body.revision >= 0
      ? body.revision
      : undefined;
  return {
    ...(Array.isArray(body.products) && body.all !== true
      ? {
          products: body.products,
          ...(Array.isArray(body.groups) && { groups: body.groups }),
          ...(Array.isArray(body.lists) && { lists: body.lists }),
          ...(body.stockLists !== undefined && {
            stockLists: body.stockLists
          }),
          ...(body.stockProducts !== undefined && {
            stockProducts: body.stockProducts
          })
        }
      : { all: true }),
    ...(revision !== undefined && { revision }),
    ...(typeof body.epoch === "string" && { epoch: body.epoch }),
    ...(body.settle === true && { settle: true })
  };
};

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
  try {
    const { mode, revision, scope } = await publishCatalogChange(
      await readRequest(request)
    );
    const revalidatedAt = new Date(Date.now()).toISOString();
    return NextResponse.json({
      ok: true,
      revalidatedAt,
      mode,
      revision,
      scope
    });
  } catch (error) {
    const code = publishErrorCode(error) ?? "REFRESH_FAILED";
    console.error("Storefront refresh failed", {
      code,
      message: (error as Error)?.message,
      causes: causesOf(error)
    });
    // 503 means a missing secret to the CMS, so every other failure is a 502 it retries.
    return NextResponse.json({ error: code }, { status: 502 });
  }
}
