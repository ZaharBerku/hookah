import { getMessages } from "next-intl/server";
import { notFound } from "next/navigation";

import { getListingTypeMessages } from "@/utils/catalog/listingType";

export async function requireListingType(
  locale: "uk" | "ru",
  category: "Coal" | "Accessory",
  type: string
) {
  const messages = await getMessages({ locale });
  if (!getListingTypeMessages(messages, category, type)) notFound();
}
