import type { NextRequest, NextResponse } from "next/server";
import { createHash, randomBytes } from "node:crypto";

import { clearOrderSession } from "@/lib/orderSession";

const SESSION = "__Host-customer";
const REGISTRATION = "__Host-customer-registration";
const SESSION_TTL = 30 * 24 * 60 * 60;
const CHALLENGE_TTL = 15 * 60;

const secret = () => randomBytes(32).toString("base64url");
const digest = (value?: string) =>
  value && /^[A-Za-z0-9_-]{43}$/.test(value)
    ? createHash("sha256").update(value).digest("hex")
    : undefined;

type CookieSource = {
  cookies: Pick<NextRequest["cookies"], "get">;
};

export const sessionDigest = ({ cookies }: CookieSource) =>
  digest(cookies.get(SESSION)?.value);

const setCookie = (
  response: NextResponse,
  name: string,
  value: string,
  maxAge: number
) => {
  response.cookies.set(name, value, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: true,
    maxAge
  });
};

export const isLogout = (action: string) =>
  action === "logout" || action === "logoutAll";

const clearAccountCookies = (response: NextResponse) => {
  setCookie(response, SESSION, "", 0);
  setCookie(response, REGISTRATION, "", 0);
};

export const clearDeviceCookies = (response: NextResponse) => {
  clearAccountCookies(response);
  clearOrderSession(response);
};

export function prepareAuth(request: NextRequest, action: string) {
  const session =
    action === "login" || action === "confirm" ? secret() : undefined;
  const registration =
    action === "register" ? secret() : request.cookies.get(REGISTRATION)?.value;
  const registrationDigest = digest(registration);
  return {
    proof: { registrationDigest, newSessionDigest: digest(session) },
    commit(response: NextResponse) {
      if (session) {
        setCookie(response, SESSION, session, SESSION_TTL);
        setCookie(response, REGISTRATION, "", 0);
      } else if (
        ["register", "resend"].includes(action) &&
        registration &&
        registrationDigest
      ) {
        setCookie(response, REGISTRATION, registration, CHALLENGE_TTL);
      } else if (isLogout(action)) {
        clearDeviceCookies(response);
      } else if (["close", "reset", "confirmEmailChange"].includes(action)) {
        clearAccountCookies(response);
      }
    }
  };
}
