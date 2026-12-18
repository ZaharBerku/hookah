import { getOperationAST } from "graphql";
import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";

import { CATALOG_GRAPHQL_PATH, fetchCatalog } from "@/lib/catalogTransport";
import { findAllowedGraphqlOperation } from "@/lib/graphqlAllowlist";
import { createRateLimiter } from "@/lib/rateLimit";
import { compactImages } from "@/utils/helpers/cmsImage";
import { getClientIp } from "@/utils/helpers/getClientIp";

export const maxDuration = 30;

const MAX_BODY_BYTES = 100_000;
const mutationRateLimiter = createRateLimiter({
  limit: 30,
  windowMs: 10 * 60 * 1000
});

const compactBody = (text: string) => {
  try {
    return JSON.stringify(compactImages(JSON.parse(text)));
  } catch {
    return text;
  }
};

// Vercel sets the secret on deployments that have Protection Bypass for Automation.
const isAutomation = (request: NextRequest) => {
  const secret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const sent = request.headers.get("x-vercel-protection-bypass");
  if (!secret || !sent) return false;
  const [expected, actual] = [Buffer.from(secret), Buffer.from(sent)];
  return expected.length === actual.length && timingSafeEqual(expected, actual);
};

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }

  let body: { query?: unknown; variables?: unknown; operationName?: unknown };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const operation =
    typeof body === "object" && body !== null
      ? findAllowedGraphqlOperation(body.query, body.variables)
      : null;
  if (!operation) {
    return NextResponse.json(
      { error: "Operation not allowed" },
      { status: 403 }
    );
  }

  if (operation.automationOnly && !isAutomation(request)) {
    return NextResponse.json(
      { error: "Operation not allowed" },
      { status: 403 }
    );
  }

  if (operation.rateLimited) {
    const limit = mutationRateLimiter.check(await getClientIp());
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Too many requests" },
        {
          status: 429,
          headers: { "Retry-After": String(limit.retryAfterSeconds) }
        }
      );
    }
  }

  const strapiUrl = process.env.STRAPI_URL || "http://127.0.0.1:1337";
  const token = process.env.API_TOKEN;
  const read = getOperationAST(operation.document)?.operation !== "mutation";
  const readPath = operation.checkoutRead?.(body.variables)
    ? "/graphql?storefront=checkout"
    : CATALOG_GRAPHQL_PATH;

  try {
    const upstream = read ? fetchCatalog : fetch;
    const response = await upstream(
      strapiUrl + (read ? readPath : "/graphql"),
      {
        method: "POST",
        cache: "no-store",
        ...(read && { signal: request.signal }),
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({
          query: body.query,
          variables: body.variables,
          operationName: body.operationName
        })
      }
    );

    return new NextResponse(compactBody(await response.text()), {
      status: response.status,
      headers: {
        "Content-Type": "application/json",
        ...(response.status === 503 && {
          "Cache-Control": "no-store",
          "Retry-After": "1"
        })
      }
    });
  } catch {
    return NextResponse.json(
      { error: "Upstream unavailable" },
      { status: 502 }
    );
  }
}
