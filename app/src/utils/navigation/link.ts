import NextLink from "next/link";
import { type ComponentProps, createElement, forwardRef } from "react";

import { listingPrefetch } from "@/lib/cachedListing";

type LinkProps = ComponentProps<typeof NextLink>;

const Link = forwardRef<HTMLAnchorElement, LinkProps>(
  function Link(props, ref) {
    return createElement(NextLink, {
      ...props,
      ref,
      prefetch: props.prefetch ?? listingPrefetch(props.href)
    });
  }
);

export default Link;
