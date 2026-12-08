"use client";

import { usePathname } from "next/navigation";

import { publicPathname } from "@/lib/cachedListing";

/** The pathname in the address bar, also while the server renders a static listing copy. */
export const usePublicPathname = () => publicPathname(usePathname() ?? "");
