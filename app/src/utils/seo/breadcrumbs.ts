import { getTranslations } from "next-intl/server";

import { CATALOG_CATEGORIES } from "@/utils/catalog/categories";
import { isUnbranded } from "@/utils/catalog/unbranded";
import type { Locale } from "@/utils/helpers/requireLocale";

interface BreadcrumbSegment {
  slug: string;
  name?: string;
  path?: string;
}

interface MenuItem {
  name: string;
  link: string;
  list?: MenuItem[];
}

export interface BreadcrumbProps {
  label: string;
  items: { name: string; path: string }[];
}

const catalogSections: readonly string[] = CATALOG_CATEGORIES;

export async function getBreadcrumbProps(
  locale: Locale,
  segments: BreadcrumbSegment[]
): Promise<BreadcrumbProps> {
  const [t, a11y, unbranded] = await Promise.all([
    getTranslations({ locale, namespace: "Breadcrumb" }),
    getTranslations({ locale, namespace: "A11y" }),
    getTranslations({ locale, namespace: "Unbranded" })
  ]);

  let menu: MenuItem[] = [];
  if (catalogSections.includes(segments[0]?.slug)) {
    const nav = await getTranslations({ locale, namespace: "Nav" });
    menu = nav.raw("menu");
  }

  let path = "";
  const items = [
    { name: t("home"), path: `/${locale}` },
    ...segments.map(({ slug, name, path: fixed }) => {
      path = fixed ?? `${path}/${encodeURIComponent(slug)}`;
      const item = menu.find(({ link }) => link === path);
      menu = item?.list ?? [];
      return {
        name: isUnbranded(slug)
          ? unbranded("name")
          : name ?? item?.name ?? t(slug),
        path: `/${locale}${path}`
      };
    })
  ];

  return { label: a11y("breadcrumb"), items };
}
