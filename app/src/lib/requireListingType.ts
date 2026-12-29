import { getMessages } from "next-intl/server";
import { notFound } from "next/navigation";

import type { ListingNamespace } from "@/utils/catalog/categories";
import { getListingTypeMessages } from "@/utils/catalog/listingType";

export async function requireListingType(
  locale: "uk" | "ru",
  category: ListingNamespace,
  type: string
) {
  const messages = await getMessages({ locale });
  const entry = getListingTypeMessages(messages, category, type);
  if (!entry) notFound();
  return entry;
}

export async function listingTypeTitle(
  locale: "uk" | "ru",
  category: ListingNamespace,
  type: string
) {
  const entry = getListingTypeMessages(
    await getMessages({ locale }),
    category,
    type
  );
  const phrase = entry?.brandListingTitle;
  if (typeof phrase === "string") return phrase;
  return entry?.title as string | undefined;
}
