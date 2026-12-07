"use client";

import { Typography } from "@/componets/atoms";
import { DynamicLinkListList } from "@/componets/molecules";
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
  Suspense,
  useCallback
} from "react";
import toast from "react-hot-toast";

import { useGetAllSearchParams, useProductListCache } from "@/hooks";
import { useListPage } from "@/hooks/useListPage";
import { usePageHref } from "@/hooks/usePageHref";
import { useRunQuery } from "@/hooks/useRunQuery";
import type { Subtype } from "@/lib/subtypes";
import {
  type InitialProductList,
  buildListFilters,
  listKey
} from "@/utils/catalog/filters";
import { fetchProductPage, listSplit } from "@/utils/catalog/productPage";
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
  category?: CategoryType;
  defaultFilter?: any;
  defaultPageFilter?: string;
  quary?: any;
  loading?: boolean;
  list?: any;
  type?: string;
  subtype?: string;
  subtypes?: Subtype[];
  initialList?: InitialProductList | null;
}

const ProductsPage: FC<ProductsPageProps> = ({
  label,
  loading,
  list,
  category,
  type,
  subtype,
  subtypes,
  quary = GET_PRODUCTS_QUERY,
  defaultFilter,
  defaultPageFilter,
  initialList
}) => {
  const initialVariables = useGetAllSearchParams();
  const locale = useLocale();
  const filterScope = { category, type, subtype, defaultFilter };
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
    const next = await fetchProductPage({
      run: runQuery,
      query: quary,
      split: listSplit(category, listSort()),
      sort: listSort(),
      locale: currentLocale,
      filters: {
        ...defaultFilter,
        ...initialVariables,
        category: { name: { eq: category } },
        type: { slugType: { eq: type } },
        ...(subtype ? { subtype: { slug: { eq: subtype } } } : {})
      },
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
        const next = await fetchProductPage({
          run: runQuery,
          query: quary,
          split: listSplit(category, listSort()),
          sort: listSort(),
          locale: currentLocale,
          filters: {
            category: { name: { eq: category } },
            type: { slugType: { eq: type } },
            ...(subtype ? { subtype: { slug: { eq: subtype } } } : {}),
            ...defaultFilter,
            ...values
          },
          page
        });
        if (request !== latestRequest.current) return;
        listCacheKey.current = cacheKey;
        setPaginationMeta(next.pagination);
        setProducts(next.products);
      } catch (error) {
        if (request === latestRequest.current) {
          toast.error("Щось пішло не так! Спробуйте ще раз)");
        }
      } finally {
        if (request === latestRequest.current) setIsLoadingProducts(false);
      }
    },
    [locale, category, type, subtype, defaultFilter, quary, runQuery]
  );

  const { updateCache, invalidateCache, getCacheKey } = useProductListCache({
    setProducts,
    setPaginationMeta,
    fetchFilterProduct,
    initialVariables,
    hasInitialList: Boolean(serverList)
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
    return <Cards />;
  }

  return (
    <section className="relative flex flex-col gap-4 w-full">
      <Typography
        className="text-xl text-black font-bold select-none"
        tag="h1"
        variant="h2"
        text={label}
      />

      {category && subtypes?.length ? (
        <DynamicLinkListList
          list={subtypes.map(({ slug, name }) => ({
            id: slug,
            attributes: { name, slug }
          }))}
          type={type}
          category={category as CategoryType}
        />
      ) : null}

      {category && (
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
      >
        {isLoadingProducts || !products ? (
          <Cards />
        ) : (
          <ProductSection
            data={products}
            fetchPaginationProduct={fetchPaginationProduct}
            paginationData={paginationMeta}
            pageHref={pageHref}
            currentPage={listPage}
          />
        )}
      </WrapperProductWithFilter>
    </section>
  );
};

const SuspendedProductsPage: FC<ProductsPageProps> = (props) => {
  return (
    <Suspense fallback={<Cards />}>
      <ProductsPage {...props} />
    </Suspense>
  );
};
export { SuspendedProductsPage as ProductsPage };
