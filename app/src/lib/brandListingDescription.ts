import { getTranslations } from "next-intl/server";

import type { InitialProductList } from "@/utils/catalog/filters";

type DescriptionInput = {
  locale: "uk" | "ru";
  heading: string;
  page: number;
  list: InitialProductList | null;
  written?: string;
} & (
  | { category: "hookah" | "coal" }
  | { category: "bong" | "pod"; type: string; name: string }
  | {
      category: "accessory";
      type: string;
      subtype?: string;
      name: string;
      slug: string;
    }
);

const normalize = (text: string) => text.trim().replace(/\s+/g, " ");
const lengthOf = (text: string) => Array.from(normalize(text)).length;
const fits = (text: string) => {
  const length = lengthOf(text);
  return length >= 90 && length <= 160;
};
// Hryvnia sign on either side, or the abbreviation and Ukrainian/Russian currency names after a number.
const fixedHryvniaPrice =
  /\u20b4\s*\d|\d\s*(?:\u20b4|\u0433\u0440(?:\u043d|\u0438\u0432\u0435\u043d\u044c?))/iu;

async function accessoryBrandDescription({
  locale,
  type,
  subtype,
  slug,
  name
}: Extract<DescriptionInput, { category: "accessory" }>) {
  const namespace = subtype
    ? `Accessory.Types.${type}.Subtypes.${subtype}.Brands`
    : `Accessory.Types.${type}.Brands`;
  const t = await getTranslations({ locale, namespace });
  const selector = /^\s*\{\s*(name|slug)\s*,\s*select\s*,/.exec(
    t.raw("description")
  )?.[1];
  if (!selector) return;
  const values = { name, slug: slug.replace(/-/g, "_") };
  const selected = t("description", values);
  // The fallback can interpolate the selector itself, including the brand name.
  const sentinel = "__missing brand__";
  const fallback = t("description", {
    ...values,
    [selector]: sentinel
  }).replaceAll(sentinel, () => (selector === "name" ? name : values.slug));
  return selected === fallback ? undefined : selected;
}

function firstName(products: unknown[]) {
  for (const row of products) {
    const name = (row as { attributes?: { name?: unknown } } | null)?.attributes
      ?.name;
    if (typeof name === "string" && name.trim())
      return normalize(name).replaceAll("«", "„").replaceAll("»", "“");
  }
}

export async function brandListingDescription(
  input: DescriptionInput
): Promise<string> {
  const { locale, category, heading, page, list } = input;
  const total = list?.pagination?.total;
  if (
    total !== 0 &&
    page === 1 &&
    (category === "hookah" || category === "accessory")
  ) {
    const written =
      input.written ??
      (category === "accessory"
        ? await accessoryBrandDescription(input)
        : undefined);
    if (written && lengthOf(written) >= 90 && !fixedHryvniaPrice.test(written))
      return written;
  }

  const t = await getTranslations({ locale, namespace: "BrandListing" });
  const suffix =
    page > 1
      ? " " +
        (await getTranslations({ locale, namespace: "Pagination" }))(
          "pageSuffix",
          { page }
        )
      : "";
  const label = normalize(heading) + suffix;
  const subject = label + ".";
  const restricted = category === "bong" || category === "pod";
  const age = restricted ? t("age") : "";
  const compose = (...facts: string[]) =>
    [subject, ...facts, age].filter(Boolean).join(" ");
  if (total === 0) return compose(t("empty"));
  if (
    !list ||
    total === undefined ||
    !Number.isSafeInteger(total) ||
    total < 0
  ) {
    const text = compose(t("unknown"), t("deliveryShort"));
    return lengthOf(text) < 90 ? compose(t("unknown"), t("delivery")) : text;
  }

  const form = new Intl.PluralRules(locale).select(total);
  const values = { total: String(total), unit: t(form) };
  if (restricted && t.has(`details.${input.type}`)) {
    const count = t("sectionCount", values);
    const details = t(`details.${input.type}`, { name: input.name });
    const full = compose(count, details, t("deliveryCompact"));
    return fits(full) ? full : compose(count, details);
  }

  const count = t("count", values);
  const product = firstName(list.products);
  const delivery = t("delivery");
  const shortDelivery = t("deliveryShort");
  const options: string[] = [];
  if (product) {
    const subtype = category === "accessory" && input.subtype;
    const key =
      restricted || subtype
        ? total === 1
          ? "subtypeSingle"
          : "subtypeSelection"
        : total === 1
          ? "single"
          : "briefSelection";
    const selection = t(key, { ...values, product });
    if (restricted) {
      options.push(
        compose(selection, t("deliveryCompact")),
        compose(selection)
      );
      if (total > 1)
        options.push(
          t("compactSelection", { heading: label, ...values, product }) +
            " " +
            age
        );
    } else {
      options.push(
        compose(selection, delivery),
        compose(selection, shortDelivery)
      );
      if (subtype) options.push(compose(selection, t("deliveryCountry")));
      options.push(compose(selection));
    }
  }
  options.push(compose(count, delivery), compose(count, shortDelivery));
  return options.find(fits) ?? compose(count);
}
