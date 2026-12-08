import { createLocalizedPathnamesNavigation } from "next-intl/navigation";
import { Pathnames, LocalePrefix } from "next-intl/routing";
import { type ComponentProps, createElement, forwardRef } from "react";

import { listingPrefetch, publicPathname } from "@/lib/cachedListing";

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

export const { getPathname, redirect, useRouter } = navigation;

type LinkProps = ComponentProps<typeof navigation.Link>;

export const Link = forwardRef<HTMLAnchorElement, LinkProps>(
  function Link(props, ref) {
    return createElement(navigation.Link, {
      ...props,
      ref,
      prefetch: props.prefetch ?? listingPrefetch(props.href)
    });
  }
) as unknown as typeof navigation.Link;

export const usePathname = (() =>
  publicPathname(navigation.usePathname())) as typeof navigation.usePathname;
