import { getMessages } from "next-intl/server";
import { notFound } from "next/navigation";

export async function requireListingType(
  locale: "uk" | "ru",
  category: "Coal" | "Accessory",
  type: string
) {
  const messages = await getMessages({ locale });
  const section = messages[category];
  const types = typeof section === "object" ? section.Types : undefined;
  if (
    typeof types !== "object" ||
    !Object.prototype.hasOwnProperty.call(types, type)
  )
    notFound();
  const entry = types[type];
  if (typeof entry !== "object" || typeof entry.title !== "string") notFound();
}
