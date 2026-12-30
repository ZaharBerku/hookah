"use client";

import { Typography } from "@/componets/atoms";
import { FilterTabs } from "@/componets/molecules/FilterTabs";
import { ListingIntro } from "@/componets/molecules/ListingIntro";
import { SiblingNav } from "@/componets/molecules/SiblingNav";
import {
  Cards,
  ProductSection,
  WrapperProductWithFilter
} from "@/componets/organisms";
import { useLocale, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import {
  FC,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useCallback
} from "react";
import toast from "react-hot-toast";

import { useGetAllSearchParams, useProductListCache } from "@/hooks";
import { useListPage } from "@/hooks/useListPage";
import { usePageHref } from "@/hooks/usePageHref";
import { useRunQuery } from "@/hooks/useRunQuery";
import type { InitialFilter } from "@/utils/catalog/filterBrands";
import {
  type InitialProductList,
  buildListFilters,
  listKey
} from "@/utils/catalog/filters";
import {
  fetchProductPage,
  leadsCheapest,
  listPageSize,
  listSplit
} from "@/utils/catalog/productPage";
import { SORT_PARAM, currentSort, parseSort } from "@/utils/catalog/sort";
import { SWIPE_WEIGHTS } from "@/utils/catalog/tobaccoWeight";
import { getLocale } from "@/utils/helpers";
import { CategoryType } from "@/utils/types";

interface BrandPageProps {
  label: string;
  intro?: string;
  slugBrand: string;
  loading: boolean;
  category: CategoryType;
  defaultPageFilter?: string;
  type?: string;
  subtype?: string;
  initialList?: InitialProductList | null;
  filterMissing?: boolean;
  initialFilter?: InitialFilter | null;
  sibling?: string;
}

const WEIGHT_FILTER = "packWeight.in";

const SWIPE_LOGO =
  "https://d2l5za98n7intq.cloudfront.net/thumbnail_swipe_1_240x240_bd659be297.webp";

const SwipeWeightList: FC = () => {
  const t = useTranslations("Weight");
  const list = SWIPE_WEIGHTS.map((size) => ({
    label: `Swipe ${t("option", { size })}`,
    value: size,
    url: SWIPE_LOGO,
    name: WEIGHT_FILTER
  }));
  return <FilterTabs list={list} />;
};

const BrandPage: FC<BrandPageProps> = ({
  label,
  intro,
  slugBrand,
  loading,
  category,
  type,
  subtype,
  defaultPageFilter,
  initialList,
  filterMissing,
  initialFilter,
  sibling
}) => {
  const initialVariables = useGetAllSearchParams();
  const locale = useLocale();
  const filterScope = { category, type, subtype, brandSlug: slugBrand };
  const initialSort = parseSort(useSearchParams().getAll(SORT_PARAM));
  const listSort = currentSort;
  const [serverList] = useState(() =>
    initialList?.key ===
    listKey(
      getLocale({ locale } as { locale: "uk" | "ru" }),
      buildListFilters({
        category,
        type,
        subtype,
        brandSlug: slugBrand,
        urlFilters: initialVariables
      }),
      initialSort
    )
      ? initialList
      : null
  );
  const [products, setProducts] = useState<any>(serverList?.products ?? null);
  const [paginationMeta, setPaginationMeta] = useState<any>(
    serverList?.pagination ?? null
  );
  const [isLoadingProducts, setIsLoadingProducts] = useState(false);
  const runQuery = useRunQuery();
  const pageHref = usePageHref();
  const listPage = useListPage();
  // The address drops its page before the list of a changed filter or sort arrives.
  const [shownPage, setShownPage] = useState(listPage);
  const pendingScrollRef = useRef<number | null>(null);
  const latestRequest = useRef(0);
  const listCacheKey = useRef<string | undefined>(undefined);
  const readCacheKey = useRef<() => string | undefined>(() => undefined);

  useLayoutEffect(() => {
    if (pendingScrollRef.current !== null) {
      window.scrollTo(0, pendingScrollRef.current);
      pendingScrollRef.current = null;
    }
  }, [products]);

  const fetchPaginationProduct = async () => {
    pendingScrollRef.current = window.scrollY;
    const request = ++latestRequest.current;
    const cacheKey = readCacheKey.current();
    const currentLocale = getLocale({ locale } as { locale: "uk" | "ru" });
    const sort = listSort();
    const next = await fetchProductPage({
      run: runQuery,
      split: listSplit(category, sort),
      leadCheapest: leadsCheapest(category, sort),
      sort,
      locale: currentLocale,
      pageSize: listPageSize(category),
      filters: buildListFilters({
        category,
        type,
        subtype,
        brandSlug: slugBrand,
        urlFilters: initialVariables
      }),
      page: (paginationMeta?.page ?? 0) + 1
    });
    if (request !== latestRequest.current) return;
    listCacheKey.current = cacheKey;
    setPaginationMeta(next.pagination);
    setProducts((currentProducts: any) => [
      ...(currentProducts || []),
      ...next.products
    ]);
  };

  const fetchFilterProduct = useCallback(
    async (values?: any, page = 1) => {
      setIsLoadingProducts(true);
      const request = ++latestRequest.current;
      const cacheKey = readCacheKey.current();
      const currentLocale = getLocale({ locale } as { locale: "uk" | "ru" });
      try {
        const sort = listSort();
        const next = await fetchProductPage({
          run: runQuery,
          split: listSplit(category, sort),
          leadCheapest: leadsCheapest(category, sort),
          sort,
          locale: currentLocale,
          pageSize: listPageSize(category),
          filters: buildListFilters({
            category,
            type,
            subtype,
            brandSlug: slugBrand,
            urlFilters: values
          }),
          page
        });
        if (request !== latestRequest.current) return;
        listCacheKey.current = cacheKey;
        setPaginationMeta(next.pagination);
        setProducts(next.products);
        setShownPage(page);
      } catch (error) {
        if (request === latestRequest.current) {
          toast.error("Щось пішло не так! Спробуйте ще раз)");
        }
      } finally {
        if (request === latestRequest.current) setIsLoadingProducts(false);
      }
    },
    [locale, category, type, subtype, slugBrand, runQuery]
  );

  const { updateCache, invalidateCache, getCacheKey } = useProductListCache({
    setProducts,
    setPaginationMeta,
    fetchFilterProduct,
    initialVariables,
    hasInitialList: Boolean(serverList),
    initialCount: serverList?.products?.length ?? 0
  });

  readCacheKey.current = getCacheKey;

  useEffect(() => {
    if (products && paginationMeta) {
      updateCache(products, paginationMeta, listCacheKey.current);
    }
  }, [products, paginationMeta]);

  const handleFetchFilterProduct = async (values?: any) => {
    invalidateCache();
    await fetchFilterProduct(values);
  };

  if (loading) {
    return null;
  }

  return (
    <section className="relative flex flex-col gap-4 w-full">
      <Typography tag="h1" text={label} />
      <ListingIntro intro={intro} locale={locale === "ru" ? "ru" : "uk"} />
      {category && sibling ? (
        <SiblingNav category={category} current={sibling} />
      ) : null}
      {slugBrand === "swipe" && <SwipeWeightList />}
      <WrapperProductWithFilter
        fetchFilterProduct={handleFetchFilterProduct}
        sortable
        defaultPageFilter={defaultPageFilter}
        scope={filterScope}
        filterMissing={filterMissing}
        initialFilter={initialFilter}
      >
        {isLoadingProducts || !products ? (
          <Cards />
        ) : (
          <ProductSection
            data={products}
            fetchPaginationProduct={fetchPaginationProduct}
            paginationData={paginationMeta}
            pageHref={pageHref}
            currentPage={shownPage}
          />
        )}
      </WrapperProductWithFilter>
    </section>
  );
};

export { BrandPage };
