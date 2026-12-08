import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { CityLinks } from "@/componets/molecules/CityLinks";
import { Head } from "@/componets/molecules/Head";
import { LandingChips } from "@/componets/molecules/LandingChips";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { SectionText } from "@/componets/organisms/SectionText";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_BRANDS_BY_TYPE_SLUG_QUERY } from "@/query/brand";
import { GET_TYPES_BY_SLUG_QUERY } from "@/query/type";
import { getTranslations } from "next-intl/server";

import { landingChipGroups } from "@/lib/bongNav";
import { bongTotalsOrEmpty } from "@/lib/bongTotals";
import { listingCityLinks } from "@/lib/landingCityLinks";
import { listPageHeading, listPageText } from "@/lib/listPageText";
import { listingFilterMissing } from "@/lib/listingFilter";
import { getListingRobots } from "@/lib/listingRobots";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { requireListingType } from "@/lib/requireListingType";
import { cachedQuery, getCachedQuery } from "@/lib/server";
import { landingsOf } from "@/utils/catalog/bong";
import { checkImageFormat, getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { faqPageJsonLd } from "@/utils/seo/faqJsonLd";
import { SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

export default async function BongType({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru"; type: string };
  searchParams: ListSearchParams;
}) {
  const locale = getLocale(params);
  await requireListingType(locale, "Bong", params.type);
  const [t, tBong] = await Promise.all([
    getTranslations({ locale, namespace: `Bong.Types.${params.type}` }),
    getTranslations({ locale, namespace: "Bong" })
  ]);

  const page = `/bong/${params.type}`;
  const [{ data, loading }, initialList, totals, filterMissing] =
    await Promise.all([
      getCachedQuery({
        params,
        query: GET_BRANDS_BY_TYPE_SLUG_QUERY,
        variables: {
          slugType: params.type,
          category: Category.BONG
        }
      }),
      getInitialProductList({
        locale: params.locale,
        searchParams,
        category: Category.BONG,
        type: params.type
      }),
      landingsOf(params.type).length
        ? bongTotalsOrEmpty(locale, searchParams)
        : null,
      listingFilterMissing({ locale, page, type: params.type, searchParams })
    ]);
  const brands = data.brands.data;
  const cityLinks = await listingCityLinks(locale, {
    category: Category.BONG,
    type: params.type
  });

  return (
    <>
      <Head structuredData={faqPageJsonLd(t.raw("faq")) ?? undefined} />
      <Breadcrumb
        {...await getBreadcrumbProps(locale, [
          { slug: "bong" },
          { slug: params.type }
        ])}
      />
      <ProductsPage
        initialList={initialList}
        loading={loading}
        label={await listPageHeading(locale, searchParams, t("title"))}
        list={brands.length ? brands : null}
        category={Category.BONG}
        type={params.type}
        defaultPageFilter={page}
        filterMissing={filterMissing}
        beforeList={
          totals ? (
            <LandingChips
              label={tBong("landingsLabel")}
              groups={await landingChipGroups(locale, params.type, totals)}
            />
          ) : undefined
        }
      />
      {cityLinks && (
        <SectionText sections={cityLinks.sections} locale={locale}>
          <CityLinks label={cityLinks.label} links={cityLinks.links} />
        </SectionText>
      )}
      <SectionFAQ
        nameTranslations={`Bong.Types.${params.type}`}
        params={params}
      />
    </>
  );
}

export async function generateMetadata({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru"; type: string };
  searchParams: ListSearchParams;
}) {
  const locale = getLocale(params);
  await requireListingType(locale, "Bong", params.type);
  const t = await getTranslations({
    locale,
    namespace: `Bong.Types.${params.type}.Metadata`
  });
  const { data } = await cachedQuery({
    query: GET_TYPES_BY_SLUG_QUERY,
    variables: {
      slug: params.type
    }
  });
  const image =
    data.types?.data?.at(0)?.attributes?.logo?.data?.attributes?.url;
  const { title, description } = await listPageText(locale, searchParams, {
    title: t("title"),
    description: t("description")
  });
  return {
    title,
    description,
    robots: await getListingRobots({
      locale,
      searchParams,
      category: Category.BONG,
      type: params.type
    }),
    alternates: buildAlternates(
      locale,
      `bong/${params.type}`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: t("title"),
      type: "website",
      images: image
        ? [
            {
              url: image,
              type: checkImageFormat(image),
              width: 200,
              height: 200,
              secureUrl: image
            }
          ]
        : SITE_OPEN_GRAPH_IMAGES,
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/bong/${params.type}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
