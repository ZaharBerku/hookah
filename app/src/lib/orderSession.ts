import type { NextRequest, NextResponse } from "next/server";
import { createHash, randomBytes } from "node:crypto";

const COOKIE = "__Host-order";
const LIFETIME = 30 * 24 * 60 * 60;

const set = (response: NextResponse, value: string, maxAge: number) =>
  response.cookies.set(COOKIE, value, {
    path: "/",
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    maxAge
  });

export const clearOrderSession = (response: NextResponse) =>
  set(response, "", 0);

export function orderSession(request: NextRequest, create = false) {
  const cookie = request.cookies.get(COOKIE)?.value;
  const current = cookie && /^[a-zA-Z0-9_-]{43}$/.test(cookie) ? cookie : null;
  if (!current && !create) return null;
  const value = current ?? randomBytes(32).toString("base64url");
  return {
    sessionDigest: createHash("sha256").update(value).digest("hex"),
    create: !current,
    commit: (response: NextResponse) => set(response, value, LIFETIME)
  };
}
