import { ipAddress } from "@vercel/functions";
import { cookies, headers } from "next/headers";

import { sessionDigest } from "@/lib/accountSession";
import { strapiAccount } from "@/lib/strapi";

/** Whether the visitor has a session. The page itself never carries the profile. */
export async function hasAccountSession(locale: string) {
  const digest = sessionDigest({ cookies: await cookies() });
  if (!digest) return false;
  try {
    const result = await strapiAccount("profile/read", {
      ip: ipAddress(await headers()) ?? "127.0.0.1",
      locale,
      sessionDigest: digest,
      input: {}
    });
    if (result.status === 401)
      return (await result.json()).error !== "SIGNED_OUT";
    await result.body?.cancel();
    return true;
  } catch {
    // The browser asks again and shows the error with a retry.
    return true;
  }
}
