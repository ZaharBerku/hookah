"use client";

import { Typography } from "@/componets/atoms";
import { BrandSkeleton } from "@/componets/molecules/DynamicLinkListList/BrandSkeleton";
import {
  Cards,
  ProductSection,
  WrapperProductWithFilter,
  WrapperWithBreadcrumb
} from "@/componets/organisms";
import clsx from "clsx";
import { Formik, FormikValues, useFormikContext } from "formik";
import { useLocale, useTranslations } from "next-intl";
import Image, { type StaticImageData } from "next/image";
import { useSearchParams } from "next/navigation";
import {
  FC,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useCallback,
  ComponentProps
} from "react";
import toast from "react-hot-toast";

import molfarChillLine from "@/assets/brand-lines/molfar-chill-line.webp";
import molfarSpiritLine from "@/assets/brand-lines/molfar-spirit-line.webp";
import molfarVirginiaLine from "@/assets/brand-lines/molfar-virginia-line.webp";
import {
  useGetAllSearchParams,
  useURLParams,
  useProductListCache
} from "@/hooks";
import { useListPage } from "@/hooks/useListPage";
import { usePageHref } from "@/hooks/usePageHref";
import { useRunQuery } from "@/hooks/useRunQuery";
import {
  type InitialProductList,
  buildListFilters,
  listKey
} from "@/utils/catalog/filters";
import { fetchProductPage, listSplit } from "@/utils/catalog/productPage";
import { SORT_PARAM, currentSort, parseSort } from "@/utils/catalog/sort";
import { getLocale } from "@/utils/helpers";
import { CategoryType } from "@/utils/types";

interface BrandPageProps {
  label: string;
  slugBrand: string;
  loading: boolean;
  category: CategoryType;
  defaultPageFilter?: string;
  type?: string;
  initialList?: InitialProductList | null;
}

const STRENGTH_FILTER = "currentProduct.tobacco.strength.in";
const WEIGHT_FILTER = "currentProduct.tobacco.weights.size.in";

interface BrandProps extends ComponentProps<"button"> {
  label: string;
  url: string | StaticImageData;
  name?: string;
}

interface DynamicLinkListListProps {
  list: any;
}

const Brand: FC<BrandProps> = ({
  label,
  value,
  url,
  name = STRENGTH_FILTER
}) => {
  const { updateURLParams } = useURLParams();
  const initialValues = useGetAllSearchParams();

  const { getFieldProps, setFieldValue, setValues } = useFormikContext();
  const field = getFieldProps(name);
  const handleClick = () => {
    const set = new Set(field.value || []);
    if (set.has(value)) {
      set.delete(value);
    } else {
      set.add(value);
    }
    const result = Array.from(set);
    updateURLParams(name, result.length ? result : undefined);
    setFieldValue(name, result.length ? result : undefined);
  };

  useEffect(() => {
    setValues(initialValues);
  }, [JSON.stringify(initialValues)]);

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-pressed={Boolean(field.value?.includes(value))}
      className={clsx(
        "flex justify-start flex-1 border-r-2 border-r-light-dark-accent w-auto lg:active:bg-gray-200 lg:hover:bg-gray-200 items-center text-sm md:text-base font-normal text-black cursor-pointer gap-2 px-2 md:px-5 py-2 border border-white border-opacity-20",
        {
          ["bg-gray-200"]: field.value?.includes(value)
        }
      )}
    >
      <span className={"h-8 min-w-8 md:h-15 md:min-w-15 relative rounded-md"}>
        <Image
          fill
          loading="lazy"
          unoptimized
          sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
          className="object-contain rounded-md"
          src={url}
          alt=""
        />
      </span>
      {label}
    </button>
  );
};

const DynamicLinkListList: FC<DynamicLinkListListProps> = ({ list }) => {
  const initialValues = useGetAllSearchParams();
  const handleSubmit = async (values: FormikValues) => {};
  return (
    <Formik initialValues={initialValues} onSubmit={handleSubmit}>
      <div className="p-2">
        <div className="bg-white shadow-3xl shadow-card-shadow-color rounded-3xl overflow-hidden -mr-1">
          <menu className="flex">
            {list
              ? list.map((item: any) => {
                  return (
                    <Brand
                      value={item.value}
                      label={item.label}
                      key={item.value}
                      url={item.url}
                      name={item.name}
                    />
                  );
                })
              : Array.from({ length: 5 }).map((_, index) => (
                  <BrandSkeleton key={index} />
                ))}
          </menu>
        </div>
      </div>
    </Formik>
  );
};

const list = [
  {
    label: "420 Light Line",
    value: "light",
    url: "https://d2l5za98n7intq.cloudfront.net/420_240x240_91bf3a05de.webp"
  },
  {
    label: "420 Classic Line",
    value: "medium",
    url: "https://d2l5za98n7intq.cloudfront.net/Group_1000006007_07960e19c0.png"
  }
];

const listMolfar = [
  {
    label: "Virginia Line",
    value: "light",
    url: molfarVirginiaLine
  },
  {
    label: "Chill Line",
    value: "medium",
    url: molfarChillLine
  },
  {
    label: "Spirit Line",
    value: "heavy",
    url: molfarSpiritLine
  }
];

const SWIPE_LOGO =
  "https://d2l5za98n7intq.cloudfront.net/swipe_1_240x240_bd659be297.webp";
const SWIPE_WEIGHTS = [50, 100, 250];

const SwipeWeightList: FC = () => {
  const t = useTranslations("Weight");
  const list = SWIPE_WEIGHTS.map((size) => ({
    label: `Swipe ${t("option", { size })}`,
    value: size,
    url: SWIPE_LOGO,
    name: WEIGHT_FILTER
  }));
  return <DynamicLinkListList list={list} />;
};

const BrandPage: FC<BrandPageProps> = ({
  label,
  slugBrand,
  loading,
  category,
  type,
  defaultPageFilter,
  initialList
}) => {
  const initialVariables = useGetAllSearchParams();
  const locale = useLocale();
  const initialSort = parseSort(useSearchParams().getAll(SORT_PARAM));
  const listSort = currentSort;
  const [serverList] = useState(() =>
    initialList?.key ===
    listKey(
      getLocale({ locale } as { locale: "uk" | "ru" }),
      buildListFilters({
        category,
        type,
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
      split: listSplit(category, listSort()),
      sort: listSort(),
      locale: currentLocale,
      filters: {
        ...initialVariables,
        brand: {
          slug: { eq: slugBrand }
        },
        category: { name: { eq: category } }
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
          split: listSplit(category, listSort()),
          sort: listSort(),
          locale: currentLocale,
          filters: {
            category: { name: { eq: category } },
            type: { slugType: { eq: type } },
            brand: {
              slug: { eq: slugBrand }
            },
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
    [locale, category, type, slugBrand, runQuery]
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
    return null;
  }

  return (
    <WrapperWithBreadcrumb
      getDefaultTextGenerator={(subpath) =>
        subpath === slugBrand ? label : subpath
      }
    >
      <section className="relative flex flex-col gap-4 w-full">
        <Typography
          className="text-xl text-black font-bold"
          tag="h1"
          variant="h2"
          text={label}
        />
        {slugBrand === "420" && <DynamicLinkListList list={list} />}
        {slugBrand === "molfar" && <DynamicLinkListList list={listMolfar} />}
        {slugBrand === "swipe" && <SwipeWeightList />}
        <WrapperProductWithFilter
          fetchFilterProduct={handleFetchFilterProduct}
          sortable
          defaultPageFilter={defaultPageFilter}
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
    </WrapperWithBreadcrumb>
  );
};

export { BrandPage };
