import { createLocalizedPathnamesNavigation } from "next-intl/navigation";
import { Pathnames, LocalePrefix } from "next-intl/routing";

import { publicPathname } from "@/lib/cachedListing";

export const defaultLocale = "uk" as const;
export const locales = ["uk", "ru"] as const;

export const pathnames: Pathnames<typeof locales> = {
  "/": "/",
  "/pathnames": {
    uk: "/pathnames",
    ru: "/pfadnamen"
  }
};

export const localePrefix: LocalePrefix<typeof locales> = "always";

const navigation = createLocalizedPathnamesNavigation({
  locales,
  pathnames,
  localePrefix
});

export const { Link, getPathname, redirect, useRouter } = navigation;

export const usePathname = (() =>
  publicPathname(navigation.usePathname())) as typeof navigation.usePathname;
