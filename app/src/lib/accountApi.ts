import { ipAddress } from "@vercel/functions";
import { type NextRequest, NextResponse } from "next/server";

import { sessionDigest } from "@/lib/accountSession";
import { readLimitedBody } from "@/lib/readLimitedBody";
import { accountEnabled, strapiAccount } from "@/lib/strapi";

export { accountEnabled };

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
  proof?: {
    registrationDigest?: string;
    newSessionDigest?: string;
    guestDigest?: string;
  }
) =>
  strapiAccount(operation, {
    ip: ipAddress(request) ?? "127.0.0.1",
    locale: request.headers.get("x-customer-locale") === "ru" ? "ru" : "uk",
    sessionDigest: sessionDigest(request),
    input,
    ...proof
  });

const validAccountRead = ({ headers }: NextRequest) =>
  ["same-origin", "none", null].includes(headers.get("sec-fetch-site"));

type Input = Record<string, unknown> | NextResponse;

/** Reads a JSON body that has exactly these fields. */
export const accountFields =
  (fields: string[], maxBytes: number) =>
  async (request: NextRequest): Promise<Input> => {
    const input = await readAccountInput(request, maxBytes);
    if (input instanceof NextResponse) return input;
    const keys = Object.keys(input);
    return keys.length === fields.length &&
      keys.every((key) => fields.includes(key))
      ? input
      : accountError(400, "INVALID_INPUT");
  };

/** Runs one operation of the signed-in customer. `present` picks what the browser may see of the answer. */
export async function accountOperation(
  request: NextRequest,
  operation: string,
  {
    input: readInput,
    guestDigest,
    errors,
    present
  }: {
    input: ReturnType<typeof accountFields>;
    guestDigest?: string;
    errors: string[];
    present: typeof privateJson;
  }
) {
  if (!accountEnabled()) return accountError(404);
  const allowed =
    request.method === "GET" ? validAccountRead : validAccountWrite;
  if (!allowed(request)) return accountError(403, "FORBIDDEN");
  if (!sessionDigest(request)) return accountError(401, "SIGNED_OUT");
  let input: Input;
  try {
    input = await readInput(request);
  } catch {
    return accountError(400, "INVALID_INPUT");
  }
  if (input instanceof NextResponse) return input;
  try {
    const result = await accountApi(request, operation, input, { guestDigest });
    const body = await result.json();
    if (!result.ok)
      return ["SIGNED_OUT", ...errors].includes(body?.error)
        ? accountError(result.status, body.error)
        : accountError(503);
    return present(body);
  } catch {
    return accountError(503);
  }
}
