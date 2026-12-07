"use client";

import { Button, Typography } from "@/componets/atoms";
import { Cards, ProductSection } from "@/componets/organisms";
import { GET_ALL_PRODUCTS_BY_NAME_QUERY } from "@/query/schema";
import { useLazyQuery } from "@apollo/client";
import { useLocale, useTranslations } from "next-intl";
import { FC, useEffect, useState } from "react";

import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";
import { getLocale } from "@/utils/helpers";

interface SearchPageProps {
  label: string;
  value: string;
  emptyMessage: string;
  errorMessage: string;
}

const SearchPage: FC<SearchPageProps> = ({
  value,
  label,
  emptyMessage,
  errorMessage
}) => {
  const [products, setProducts] = useState<any>(null);
  const [failed, setFailed] = useState(false);
  const [pagination, setPagination] = useState<{
    page: number;
    pageCount: number;
  }>();
  const locale = useLocale();
  const t = useTranslations();
  const messages = useCheckoutReadMessages();
  const [fetchProducts, { loading }] = useLazyQuery(
    GET_ALL_PRODUCTS_BY_NAME_QUERY
  );

  const fetchPaginationProduct = async () => {
    const currentLocale = getLocale({ locale } as { locale: "uk" | "ru" });
    const result = await fetchProducts({
      variables: {
        name: value,
        locale: currentLocale,
        page: (pagination?.page ?? 0) + 1
      }
    }).catch(() => null);
    const page = result?.data?.products;
    if (result?.error || !Array.isArray(page?.data)) {
      setFailed(true);
      return;
    }
    setFailed(false);
    setPagination(page.meta?.pagination);
    setProducts((currentProducts: any) => [
      ...(currentProducts || []),
      ...page.data
    ]);
  };

  useEffect(() => {
    fetchPaginationProduct();
  }, []);

  if (products === null && loading) {
    return <Cards />;
  }

  return (
    <section className="relative flex flex-col gap-4 w-full">
      <Typography
        className="text-xl text-black font-bold"
        tag="h1"
        text={label}
      />
      {failed && (
        <div role="status">
          <p>{errorMessage}</p>
          <Button
            type="button"
            color="second"
            onClick={fetchPaginationProduct}
            disabled={loading}
          >
            {messages.retry}
          </Button>
        </div>
      )}
      {products?.length ? (
        <>
          <h2 className="sr-only">{t("A11y.searchResults")}</h2>
          <ProductSection
            data={products}
            fetchPaginationProduct={failed ? undefined : fetchPaginationProduct}
            paginationData={pagination}
          />
        </>
      ) : (
        products !== null && !failed && <p>{emptyMessage}</p>
      )}
    </section>
  );
};

export { SearchPage };
