import { type NextRequest, NextResponse } from "next/server";

const ANALYTICS_PATH = /^\/ingest(?:\/|$)/i;
const DELIVERY_HEADER =
  /^(?:(?:accept|content|if|sec|x-forwarded)(?:-.+)?|cache-control|connection|host|origin|pragma|range|transfer-encoding|user-agent|x-real-ip)$/;

const isAnalyticsPath = (pathname: string) => {
  if (ANALYTICS_PATH.test(pathname)) return true;
  // Next matches the decoded pathname too.
  try {
    return ANALYTICS_PATH.test(decodeURIComponent(pathname));
  } catch {
    return false;
  }
};

/**
 * The rewrites of `/ingest` pass a request on to PostHog as it came, with the session cookie and the full address of the page.
 * Only the headers that the delivery needs may leave the store.
 */
export const forwardAnalytics = (request: NextRequest) => {
  if (!isAnalyticsPath(request.nextUrl.pathname)) return;
  const headers = new Headers(
    Array.from(request.headers).filter(([name]) => DELIVERY_HEADER.test(name))
  );
  return NextResponse.next({ request: { headers } });
};
