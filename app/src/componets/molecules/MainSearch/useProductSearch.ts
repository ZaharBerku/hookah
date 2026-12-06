"use client";

import { SEARCH_PRODUCTS_QUERY } from "@/query/schema";
import { useLazyQuery } from "@apollo/client";
import { useLocale } from "next-intl";
import { useState } from "react";

import { useAsyncList } from "@/hooks";
import { getCardPackWeight } from "@/utils/catalog/tobaccoWeight";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { locales } from "@/utils/navigation";
import { getProductHref } from "@/utils/seo/productPath";
import { OptionsType } from "@/utils/types";

export const useProductSearch = () => {
  const locale = useLocale();
  const [data, setData] = useState<OptionsType[]>([]);
  const [searchProducts, { loading }] = useLazyQuery(SEARCH_PRODUCTS_QUERY, {
    onCompleted: (result) => {
      const options = result?.products?.data
        ?.filter((item: any) => getProductHref(item.attributes))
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
      setData(options || []);
    }
  });

  const list = useAsyncList<any>({
    asyncFunction: async (query) => {
      await searchProducts(query);
    }
  });

  const search = (name: string) => {
    const currentLocale = locales.includes(locale as "uk" | "ru")
      ? locale
      : "uk";
    list.fetch({ variables: { locale: currentLocale, name, limit: 10 } });
  };

  return { data, setData, loading, search };
};
