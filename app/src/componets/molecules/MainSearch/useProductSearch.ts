"use client";

import { SEARCH_PRODUCTS_QUERY } from "@/query/schema";
import { useLazyQuery } from "@apollo/client";
import { useLocale } from "next-intl";
import { useRef, useState } from "react";

import { useAsyncList } from "@/hooks";
import { getCardPackWeight } from "@/utils/catalog/tobaccoWeight";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { locales } from "@/utils/navigation";
import { getProductHref } from "@/utils/seo/productPath";
import { OptionsType } from "@/utils/types";

const toOptions = (result: any): OptionsType[] =>
  (result?.products?.data ?? [])
    .filter((item: any) => getProductHref(item.attributes))
    .map((item: any) => ({
      image: replaceS3WithCDN(
        item.attributes.previewImage?.data?.attributes?.url
      ),
      alt:
        item.attributes.previewImage?.data?.attributes?.alternativeText ||
        item.attributes.name,
      price: item.attributes.price,
      discount: item.attributes.discount,
      weight: getCardPackWeight(item.attributes),
      label: item.attributes.name,
      value: getProductHref(item.attributes)
    }));

export const useProductSearch = () => {
  const locale = useLocale();
  const latest = useRef("");
  const [data, setData] = useState<OptionsType[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchProducts] = useLazyQuery(SEARCH_PRODUCTS_QUERY);

  const list = useAsyncList<any>({
    asyncFunction: async (query) => {
      const name = query.variables.name;
      try {
        const { data: result } = await searchProducts(query);
        if (name === latest.current) setData(toOptions(result));
      } finally {
        if (name === latest.current) setLoading(false);
      }
    }
  });

  const cancel = () => {
    latest.current = "";
    list.cancel();
    setLoading(false);
    setData([]);
  };

  const search = (name: string) => {
    if (!name.trim()) return cancel();
    const currentLocale = locales.includes(locale as "uk" | "ru")
      ? locale
      : "uk";
    latest.current = name;
    setLoading(true);
    list.fetch({ variables: { locale: currentLocale, name, limit: 10 } });
  };

  return { data, loading, search, cancel };
};
