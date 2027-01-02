import type { NextRequest } from "next/server";

import { withReadDeadline } from "@/lib/withTimeout";

const LOOKUP_TIMEOUT_MS = 1500;

// Next strips the RSC headers before middleware, so client navigations and
// prefetches are told apart by the browser's fetch destination.
export const isDocumentRequest = (request: NextRequest) => {
  const destination = request.headers.get("sec-fetch-dest");
  return !destination || destination === "document";
};

const readLookup = async (
  request: NextRequest,
  apiPath: string,
  timeoutMs = LOOKUP_TIMEOUT_MS
) => {
  const cookie = request.headers.get("cookie");
  // Only protected preview deployments need the visitor's cookie to reach the endpoint.
  const forwardCookie = cookie && process.env.VERCEL_ENV !== "production";
  return withReadDeadline(
    async (signal) => {
      const response = await fetch(new URL(apiPath, request.nextUrl.origin), {
        headers: forwardCookie ? { cookie } : {},
        redirect: "manual",
        signal
      });
      if (response.status !== 200) return;
      return (await response.json()) as {
        path?: unknown;
        current?: unknown;
        retired?: unknown;
      } | null;
    },
    timeoutMs,
    "Internal path lookup timed out",
    request.signal
  );
};

export const lookupPath = async (request: NextRequest, apiPath: string) =>
  (await readLookup(request, apiPath))?.path;

/** The looked-up path and whether it is current; undefined when the lookup failed. */
export const lookupRoute = async (
  request: NextRequest,
  apiPath: string,
  timeoutMs?: number
) => {
  const answer = await readLookup(request, apiPath, timeoutMs);
  return answer
    ? {
        path: answer.path,
        current: answer.current === true,
        retired: answer.retired === true
      }
    : undefined;
};
