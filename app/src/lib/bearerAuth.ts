import { createHash, timingSafeEqual } from "node:crypto";

const digest = (value: string) => createHash("sha256").update(value).digest();

export const hasBearerToken = (authorization: string | null, secret: string) =>
  timingSafeEqual(digest(authorization ?? ""), digest(`Bearer ${secret}`));
