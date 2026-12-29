import { ipAddress } from "@vercel/functions";
import { type NextRequest, NextResponse } from "next/server";

import { sessionDigest } from "@/lib/accountSession";
import { readLimitedBody } from "@/lib/readLimitedBody";
import { strapiAccount } from "@/lib/strapi";

export { accountEnabled } from "@/lib/strapi";

export const privateJson = (body: unknown, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" }
  });

export const accountError = (status: number, error = "UNAVAILABLE") =>
  privateJson({ error }, status);

export const validAccountWrite = (request: NextRequest) => {
  const { headers, nextUrl } = request;
  const site = headers.get("sec-fetch-site");
  const host = headers.get("host") ?? nextUrl.host;
  return (
    headers.get("origin") === `${nextUrl.protocol}//${host}` &&
    (!site || site === "same-origin") &&
    headers.get("x-customer-action") === "1" &&
    headers.get("content-type")?.split(";")[0].trim().toLowerCase() ===
      "application/json"
  );
};

export async function readAccountInput(request: NextRequest, maxBytes: number) {
  if (request.nextUrl.search) return accountError(400, "INVALID_INPUT");
  const raw = await readLimitedBody(request, maxBytes);
  if (raw === null) return accountError(413, "INVALID_INPUT");
  const data = JSON.parse(raw);
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    Object.hasOwn(data, "customerId")
  ) {
    return accountError(400, "INVALID_INPUT");
  }
  return data as Record<string, unknown>;
}

export const accountApi = (
  request: NextRequest,
  operation: string,
  input: Record<string, unknown>,
  proof?: { registrationDigest?: string; newSessionDigest?: string }
) =>
  strapiAccount(operation, {
    ip: ipAddress(request) ?? "127.0.0.1",
    locale: request.headers.get("x-customer-locale") === "ru" ? "ru" : "uk",
    sessionDigest: sessionDigest(request),
    input,
    ...proof
  });
