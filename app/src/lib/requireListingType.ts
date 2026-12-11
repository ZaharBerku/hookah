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
  if (!getListingTypeMessages(messages, category, type)) notFound();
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
  return entry?.title as string | undefined;
}
