import { getTranslations } from "next-intl/server";

import type { InitialProductList } from "@/utils/catalog/filters";

type DescriptionInput = {
  locale: "uk" | "ru";
  category: "hookah" | "coal" | "accessory" | "bong" | "pod";
  heading: string;
  page: number;
  list: InitialProductList | null;
  written?: string;
};

const normalize = (text: string) => text.trim().replace(/\s+/g, " ");
const lengthOf = (text: string) => Array.from(normalize(text)).length;
const fits = (text: string) => {
  const length = lengthOf(text);
  return length >= 90 && length <= 160;
};
const fixedHryvniaPrice = /\d\s*(?:\u0433\u0440\u043d|\u20b4)/iu;

function firstName(products: unknown[]) {
  for (const row of products) {
    const name = (row as { attributes?: { name?: unknown } } | null)?.attributes
      ?.name;
    if (typeof name === "string" && name.trim()) return normalize(name);
  }
}

export async function brandListingDescription({
  locale,
  category,
  heading,
  page,
  list,
  written
}: DescriptionInput): Promise<string> {
  if (
    page === 1 &&
    (category === "hookah" || category === "accessory") &&
    written &&
    lengthOf(written) >= 90 &&
    !fixedHryvniaPrice.test(written)
  )
    return written;

  const t = await getTranslations({ locale, namespace: "BrandListing" });
  const suffix =
    page > 1
      ? " " +
        (await getTranslations({ locale, namespace: "Pagination" }))(
          "pageSuffix",
          { page }
        )
      : "";
  const subject = normalize(heading) + suffix + ".";
  const age = category === "pod" || category === "bong" ? t("age") : "";
  const compose = (...facts: string[]) =>
    [subject, ...facts, age].filter(Boolean).join(" ");
  const total = list?.pagination?.total;
  if (total === 0) return compose(t("empty"));
  if (!list || total === undefined || !Number.isSafeInteger(total) || total < 0)
    return compose(t("unknown"));

  const form = new Intl.PluralRules(locale).select(total);
  const values = { total: String(total), unit: t(form) };
  const count = t("count", values);
  const product = category === "pod" ? undefined : firstName(list.products);
  const delivery = t("delivery");
  const shortDelivery = t("deliveryShort");
  const options: string[] = [];
  if (product) {
    const example = t("example", { product });
    options.push(
      compose(count, example, delivery),
      compose(example, count, shortDelivery),
      compose(example, count),
      compose(
        t(total === 1 ? "single" : "briefSelection", { ...values, product })
      )
    );
  }
  options.push(compose(count, delivery), compose(count, shortDelivery));
  if (list.products.length) options.push(compose(count, t("card")));
  return options.find(fits) ?? compose(count);
}
