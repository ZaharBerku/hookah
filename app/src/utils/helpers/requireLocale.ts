import { notFound } from "next/navigation";

import { locales } from "@/utils/navigation";

export type Locale = (typeof locales)[number];

export function requireLocale(rawLocale: string): Locale {
  const locale = locales.find(
    (supportedLocale) => supportedLocale === rawLocale
  );
  if (!locale) notFound();
  return locale;
}
