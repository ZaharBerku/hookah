import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import {
  SectionText,
  type TextSection
} from "@/componets/organisms/SectionText";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_TYPES_BY_SLUG_QUERY } from "@/query/type";
import { getMessages, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import {
  isLaterListPage,
  listPageHeading,
  listPageText
} from "@/lib/listPageText";
import { listingFilter } from "@/lib/listingFilter";
import { getListingRobots } from "@/lib/listingRobots";
import { listingShortcuts } from "@/lib/listingShortcuts";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { requireListingType } from "@/lib/requireListingType";
import { cachedQuery } from "@/lib/server";
import { loadSubtypeBrands } from "@/lib/subtypes";
import { getListingSubtypeMessages } from "@/utils/catalog/listingType";
import { isSubtypeOf } from "@/utils/catalog/subtypes";
import { checkImageFormat, getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { faqPageJsonLd } from "@/utils/seo/faqJsonLd";
import { productItemListJsonLd } from "@/utils/seo/itemListJsonLd";
import { SITE_NAME } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

const breadcrumbSegments = (
  type: string,
  current: { slug: string; name: string }
) => [{ slug: "accessory" }, { slug: type }, current];

export type SubtypePageProps = {
  params: Promise<{ locale: "uk" | "ru"; type: string; brand?: string }>;
  searchParams: Promise<ListSearchParams>;
};

export async function requireSubtype(
  locale: "uk" | "ru",
  type: string,
  subtype: string
) {
  await requireListingType(locale, "Accessory", type);
  if (!isSubtypeOf(type, subtype)) notFound();
  const entry = getListingSubtypeMessages(
    await getMessages({ locale }),
    "Accessory",
    type,
    subtype
  );
  if (!entry) notFound();
  const name = typeof entry.name === "string" ? entry.name : entry.title;
  return { entry, current: { slug: subtype, name: name as string } };
}

export async function subtypeListingPage(
  subtype: string,
  props: SubtypePageProps
) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const locale = getLocale(params);
  const { type } = params;
  const { entry, current } = await requireSubtype(locale, type, subtype);
  const [brands, initialList, filter] = await Promise.all([
    loadSubtypeBrands(locale, type, subtype),
    getInitialProductList({
      locale,
      searchParams,
      category: Category.ACCESSORY,
      type,
      subtype,
      path: `accessory/${type}/${subtype}`
    }),
    listingFilter({
      locale,
      category: Category.ACCESSORY,
      page: "/accessory/*",
      type,
      subtype,
      searchParams
    })
  ]);
  const laterPage = isLaterListPage(searchParams);

  const breadcrumbs = await getBreadcrumbProps(
    locale,
    breadcrumbSegments(type, current)
  );

  return (
    <>
      <Head
        structuredData={
          laterPage ? undefined : faqPageJsonLd(entry.faq) ?? undefined
        }
      />
      <Breadcrumb {...breadcrumbs} />
      <ProductsPage
        initialList={initialList}
        loading={false}
        label={await listPageHeading(
          locale,
          searchParams,
          entry.title as string,
          breadcrumbs
        )}
        list={brands}
        category={Category.ACCESSORY}
        type={type}
        subtype={subtype}
        defaultPageFilter="accessory:*"
        filterMissing={filter.filterMissing}
        initialFilter={filter.initialFilter}
      />
      <Head structuredData={productItemListJsonLd(locale, initialList)} />
      {await listingShortcuts({
        locale,
        category: Category.ACCESSORY,
        searchParams,
        initialList,
        type,
        subtype,
        brands: brands.map(({ attributes }) => attributes)
      })}
      {!laterPage && Array.isArray(entry.sections) && (
        <SectionText
          sections={entry.sections as TextSection[]}
          locale={locale}
        />
      )}
      {!laterPage && Array.isArray(entry.faq) && entry.faq.length > 0 && (
        <SectionFAQ
          nameTranslations={`Accessory.Types.${type}.Subtypes.${subtype}`}
          params={params}
        />
      )}
    </>
  );
}

export async function subtypeListingMetadata(
  subtype: string,
  props: SubtypePageProps
) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const locale = getLocale(params);
  const { type } = params;
  const { current } = await requireSubtype(locale, type, subtype);
  const t = await getTranslations({
    locale,
    namespace: `Accessory.Types.${type}.Subtypes.${subtype}`
  });
  const { data } = await cachedQuery({
    query: GET_TYPES_BY_SLUG_QUERY,
    variables: { slug: type }
  });
  const image =
    data.types?.data?.at(0)?.attributes?.logo?.data?.attributes?.url;
  const { title, description } = await listPageText(
    locale,
    searchParams,
    {
      title: t("Metadata.title"),
      description: t("Metadata.description")
    },
    breadcrumbSegments(type, current),
    { heading: t.has("title") ? t("title") : undefined }
  );
  return {
    title,
    description,
    robots: await getListingRobots({
      locale,
      searchParams,
      category: Category.ACCESSORY,
      type,
      subtype
    }),
    alternates: buildAlternates(
      locale,
      `accessory/${type}/${subtype}`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      type: "website",
      images: [
        {
          url: image,
          type: checkImageFormat(image),
          width: 200,
          height: 200,
          secureUrl: image
        }
      ],
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/accessory/${type}/${subtype}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
