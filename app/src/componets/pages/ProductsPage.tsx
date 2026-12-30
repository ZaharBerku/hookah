"use client";

import { Typography } from "@/componets/atoms";
import { DynamicLinkListList } from "@/componets/molecules";
import { ListingIntro } from "@/componets/molecules/ListingIntro";
import { SiblingNav } from "@/componets/molecules/SiblingNav";
import {
  ProductSection,
  WrapperProductWithFilter,
  Cards
} from "@/componets/organisms";
import { GET_PRODUCTS_QUERY } from "@/query/schema";
import { useLocale } from "next-intl";
import { useSearchParams } from "next/navigation";
import {
  FC,
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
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
  type LandingFilter,
  buildListFilters,
  listKey
} from "@/utils/catalog/filters";
import {
  fetchProductPage,
  leadsCheapest,
  listPageSize,
  listSplit,
  mixesBrands
} from "@/utils/catalog/productPage";
import {
  DEFAULT_SORT,
  SORT_PARAM,
  currentSort,
  parseSort
} from "@/utils/catalog/sort";
import { getLocale } from "@/utils/helpers";
import { CategoryType } from "@/utils/types";

interface ProductsPageProps {
  label: string;
  intro?: string;
  category?: CategoryType;
  defaultFilter?: any;
  defaultPageFilter?: string;
  quary?: any;
  loading?: boolean;
  list?: any;
  type?: string;
  subtype?: string;
  landing?: LandingFilter;
  initialList?: InitialProductList | null;
  filterMissing?: boolean;
  initialFilter?: InitialFilter | null;
  sibling?: string;
}

const ProductList: FC<ProductsPageProps> = ({
  list,
  category,
  type,
  subtype,
  landing,
  quary = GET_PRODUCTS_QUERY,
  defaultFilter,
  defaultPageFilter,
  initialList,
  filterMissing,
  initialFilter,
  sibling
}) => {
  const initialVariables = useGetAllSearchParams();
  const locale = useLocale();
  const filterScope = { category, type, subtype, defaultFilter, landing };
  const searchParams = useSearchParams();
  const sortable = quary === GET_PRODUCTS_QUERY;
  const initialSort = sortable
    ? parseSort(searchParams.getAll(SORT_PARAM))
    : DEFAULT_SORT;
  const listSort = () => (sortable ? currentSort() : DEFAULT_SORT);
  const [serverList] = useState(() =>
    initialList?.key ===
    listKey(
      getLocale({ locale } as { locale: "uk" | "ru" }),
      buildListFilters({
        category,
        type,
        subtype,
        defaultFilter,
        landing,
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
    const filters = buildListFilters({
      category,
      type,
      subtype,
      defaultFilter,
      landing,
      urlFilters: initialVariables
    });
    const next = await fetchProductPage({
      run: runQuery,
      query: quary,
      split: listSplit(category, sort),
      sort,
      mixBrands: sortable && mixesBrands(category, sort, filters),
      leadCheapest: leadsCheapest(category, sort),
      locale: currentLocale,
      pageSize: listPageSize(category),
      filters,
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
        const filters = buildListFilters({
          category,
          type,
          subtype,
          defaultFilter,
          landing,
          urlFilters: values
        });
        const next = await fetchProductPage({
          run: runQuery,
          query: quary,
          split: listSplit(category, sort),
          sort,
          mixBrands: sortable && mixesBrands(category, sort, filters),
          leadCheapest: leadsCheapest(category, sort),
          locale: currentLocale,
          pageSize: listPageSize(category),
          filters,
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
    [locale, category, type, subtype, landing, defaultFilter, quary, runQuery]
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

  return (
    <>
      {category && sibling ? (
        <SiblingNav category={category} current={sibling} />
      ) : null}
      {category && list !== null && (
        <DynamicLinkListList
          list={list}
          type={subtype ? `${type}/${subtype}` : type}
          category={category as CategoryType}
        />
      )}

      <WrapperProductWithFilter
        fetchFilterProduct={handleFetchFilterProduct}
        sortable={sortable}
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
    </>
  );
};

const ProductsPage: FC<ProductsPageProps> = (props) => {
  const { label, intro, loading } = props;
  const locale = useLocale();

  if (loading) {
    return <Cards />;
  }

  return (
    <section className="relative flex flex-col gap-4 w-full">
      <Typography className="select-none" tag="h1" text={label} />
      <ListingIntro intro={intro} locale={locale === "ru" ? "ru" : "uk"} />
      <ProductList {...props} />
    </section>
  );
};

export { ProductsPage };
