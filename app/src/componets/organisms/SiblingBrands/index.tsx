import {
  GET_ALL_BRANDS_QUERY,
  GET_BRANDS_BY_TYPE_SLUG_QUERY
} from "@/query/brand";
import { getTranslations } from "next-intl/server";

import { getCachedQuery } from "@/lib/server";
import { withReadDeadline } from "@/lib/withTimeout";
import { isUnbranded } from "@/utils/catalog/unbranded";

import { BrandLinks } from "../BrandLinks";

interface SiblingBrandsProps {
  locale: "uk" | "ru";
  category: string;
  type?: string;
  current: string;
  total?: number;
}

type Brand = { attributes: { name: string; slug: string } };

const SiblingBrands = async ({
  locale,
  category,
  type,
  current,
  total
}: SiblingBrandsProps) => {
  if (total !== 0) return null;
  const [t, crumbs] = await Promise.all([
    getTranslations({ locale, namespace: "BrandFallback" }),
    getTranslations({ locale, namespace: "Breadcrumb" })
  ]);
  const href = `/${locale}/${category}${type ? `/${type}` : ""}`;
  let brands: Brand[] = [];
  try {
    const { data } = await withReadDeadline(
      (signal) =>
        getCachedQuery({
          params: { locale },
          query: type ? GET_BRANDS_BY_TYPE_SLUG_QUERY : GET_ALL_BRANDS_QUERY,
          variables: type ? { slugType: type, category } : { category },
          signal
        }),
      5000,
      "Sibling brands timed out"
    );
    brands = data?.brands?.data ?? [];
  } catch {
    brands = [];
  }
  return (
    <BrandLinks
      title={t("similar")}
      groups={[
        {
          name: crumbs(type ?? category),
          href,
          brands: brands
            .filter(
              ({ attributes: { slug } }) =>
                slug !== current && !isUnbranded(slug)
            )
            .map(({ attributes: { name, slug } }) => ({
              name,
              href: `${href}/${slug}`
            }))
        }
      ]}
    />
  );
};

export { SiblingBrands };
