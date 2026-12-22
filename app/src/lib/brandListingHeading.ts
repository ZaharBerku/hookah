import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { brandHeadingInContext } from "@/lib/brandTexts";
import { listingTypeTitle } from "@/lib/requireListingType";
import { isUnbranded } from "@/utils/catalog/unbranded";

export type HeadingInput = {
  locale: "uk" | "ru";
  category: "accessory" | "coal" | "bong" | "pod";
  type: string;
  subtype?: string;
  slug: string;
  name: string;
  written?: string;
};

export async function brandListingHeading(
  input: HeadingInput
): Promise<string> {
  const { locale, category, type, subtype, slug, written } = input;
  const unbranded = isUnbranded(slug);
  const name = unbranded
    ? (await getTranslations({ locale, namespace: "Unbranded" }))("inline")
    : input.name || slug;

  if (category === "bong" || category === "pod") {
    if (category === "bong" && type === "bonhy" && !unbranded) {
      const t = await getTranslations({ locale, namespace: "BrandListing" });
      return t("bongs", { name });
    }
    const section = category === "bong" ? "Bong" : "Pod";
    const t = await getTranslations({
      locale,
      namespace: `${section}.Types.${type}.Brands`
    });
    return t("title", { name });
  }

  if (category === "accessory" && type === "kalaudi") {
    const t = await getTranslations({ locale, namespace: "BrandListing" });
    return written
      ? t("heatControlNamed", { heading: written })
      : t("heatControl", { name });
  }
  if (category === "accessory" && written) return written;

  let context: unknown;
  if (category === "accessory" && subtype !== undefined) {
    const t = await getTranslations({ locale, namespace: "Accessory.Types" });
    const key = `${type}.Subtypes.${subtype}.title`;
    if (!t.has(key)) notFound();
    context = t.raw(key);
  } else {
    context = await listingTypeTitle(
      locale,
      category === "coal" ? "Coal" : "Accessory",
      type
    );
  }
  if (typeof context !== "string") notFound();
  const heading = await brandHeadingInContext(locale, slug, name, context);
  return heading ?? notFound();
}
