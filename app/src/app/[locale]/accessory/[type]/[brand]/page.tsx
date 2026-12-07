import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { BrandPage } from "@/componets/pages/BrandPage";
import { GET_BRAND_BY_SLUG_QUERY } from "@/query/brand";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { getBrandTexts } from "@/lib/brandTexts";
import { listPageText } from "@/lib/listPageText";
import { getListingRobots } from "@/lib/listingRobots";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { requireListingType } from "@/lib/requireListingType";
import { cachedQuery } from "@/lib/server";
import { subtypeChips } from "@/lib/subtypes";
import { checkImageFormat, getLocale } from "@/utils/helpers";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

export default async function Brand({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru"; brand: string; type: string };
  searchParams: ListSearchParams;
}) {
  const locale = getLocale(params);
  await requireListingType(locale, "Accessory", params.type);
  const [{ loading, data }, initialList, subtypes] = await Promise.all([
    cachedQuery({
      query: GET_BRAND_BY_SLUG_QUERY,
      variables: {
        slug: params.brand,
        slugType: params.type
      }
    }),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.ACCESSORY,
      type: params.type,
      brandSlug: params.brand
    }),
    subtypeChips(locale, params.type, params.brand)
  ]);

  if (!data.brands?.data?.length) notFound();
  const brandTexts = await getBrandTexts(
    getLocale(params),
    `Accessory.Types.${params.type}.Brands.${params.brand}`,
    data.brands.data.at(0)?.attributes?.name ?? params.brand
  );

  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(getLocale(params), [
          { slug: "accessory" },
          { slug: params.type },
          { slug: params.brand, name: data.brands.data.at(0).attributes.name }
        ])}
      />
      <BrandPage
        initialList={initialList}
        loading={loading}
        label={data.brands?.data.at(0)?.attributes?.name}
        slugBrand={params.brand}
        subtypes={subtypes}
        category={Category.ACCESSORY}
        type={params.type}
        defaultPageFilter={"/accessory/*"}
      />
      {brandTexts.hasFaq && (
        <SectionFAQ
          nameTranslations={`Accessory.Types.${params.type}.Brands.${params.brand}`}
          params={params}
        />
      )}
    </>
  );
}

export async function generateMetadata({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru"; brand: string; type: string };
  searchParams: ListSearchParams;
}) {
  const locale = getLocale(params);
  await requireListingType(locale, "Accessory", params.type);
  const { data } = await cachedQuery({
    query: GET_BRAND_BY_SLUG_QUERY,
    variables: {
      slug: params.brand,
      slugType: params.type
    }
  });
  if (!data.brands?.data?.length) notFound();
  const brand = data?.brands?.data?.at(0)?.attributes;
  const image = replaceS3WithCDN(brand?.logo?.data?.attributes?.url);
  const t = await getTranslations({
    locale,
    namespace: `Accessory.Types.${params.type}.Brands`
  });
  const { title: brandTitle } = await getBrandTexts(
    locale,
    `Accessory.Types.${params.type}.Brands.${params.brand}`,
    brand?.name ?? params.brand
  );
  const { title, description } = await listPageText(locale, searchParams, {
    title: brandTitle,
    description: t("description", {
      name: brand?.name,
      slug: params.brand.replace(/-/g, "_")
    })
  });
  return {
    title,
    description,
    robots: await getListingRobots({
      locale,
      searchParams,
      category: Category.ACCESSORY,
      type: params.type,
      brandSlug: params.brand
    }),
    alternates: buildAlternates(
      locale,
      `accessory/${params.type}/${params.brand}`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: brandTitle,
      images: [
        {
          url: image,
          type: checkImageFormat(image),
          width: 200,
          height: 200,
          secureUrl: image
        }
      ],
      type: "website",
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/accessory/${params.type}/${params.brand}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
