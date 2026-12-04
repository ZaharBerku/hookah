"use client";

import { Button } from "@/componets/atoms";
import { Autocomplete } from "@/componets/molecules";
import { SEARCH_PRODUCTS_QUERY } from "@/query/schema";
import { useLazyQuery } from "@apollo/client";
import { useLocale, useTranslations } from "next-intl";
import { ChangeEvent, FormEvent, useRef, useState } from "react";
import { KeyboardEvent } from "react";

import { useAsyncList } from "@/hooks";
import { getCardPackWeight } from "@/utils/catalog/tobaccoWeight";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { locales, useRouter } from "@/utils/navigation";
import { getProductHref } from "@/utils/seo/productPath";
import { OptionsType } from "@/utils/types";

const MainSearch = () => {
  const t = useTranslations("Home.Header.Search");
  const tA11y = useTranslations("A11y");
  const router = useRouter();
  const locale = useLocale();
  const formRef = useRef<HTMLFormElement>(null);
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);
  const [data, setData] = useState([]);
  const [searchProducts, { loading }] = useLazyQuery(SEARCH_PRODUCTS_QUERY, {
    onCompleted: (result) => {
      const data = result?.products?.data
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

      setData(data || []);
    }
  });

  const listProducts = useAsyncList<any>({
    asyncFunction: async (query) => {
      await searchProducts(query);
    }
  });

  const handleOptionClick = (option: OptionsType) => {
    router.push(option.value);
    setValue("");
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (value) {
      const query = new URLSearchParams({ seach: value }).toString();
      router.push(`/search?${query}`);
      setValue("");
      setOpen(false);
    }
  };

  const handleChangeSearch = (event: ChangeEvent<HTMLInputElement>) => {
    const currentLocale = locales.includes(locale as "uk" | "ru")
      ? locale
      : "uk";
    listProducts.fetch({
      variables: { locale: currentLocale, name: event.target.value, limit: 10 }
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (window.innerWidth >= 768) {
      if (event.key === "Enter") {
        event.preventDefault();
        formRef.current?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true })
        );
      }
    }
  };

  return (
    <form
      ref={formRef}
      role="search"
      className="w-full relative"
      noValidate={false}
      onSubmit={handleSubmit}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/images/winter/holly.webp"
        width={48}
        height={48}
        loading="lazy"
        decoding="async"
        alt=""
        className="absolute pointer-events-none z-50 w-12 h-12 hidden md:block -right-5 -top-5"
      />
      <Autocomplete
        open={open}
        setOpen={setOpen}
        autoComplete="off"
        name={"search"}
        aria-label={tA11y("search")}
        className="text-base md:text-sm leading-5 w-full rounded-md !outline-none"
        onKeyDown={handleKeyDown}
        classes={{
          containerInput:
            "gap-3 pr-0 border-light-dark-secondary md:border-black !rounded-md",
          list: "h-[calc(100dvh-81px)] md:h-auto !max-h-max md:!max-h-60 !fixed md:!absolute !inset-0 md:!inset-auto md:!left-0 !top-[81px] md:!top-full !mt-0 md:!my-1 !border-0 md:!border"
        }}
        placeholder={t("placeholder")}
        emptyText={t("nothingFound")}
        sideElements={{
          right: (
            <Button
              color="accent"
              type="submit"
              rounded="none"
              className="!h-12 md:!h-full -mr-px md:mr-0 px-3 !text-base md:px-6 !rounded-r-md"
            >
              {t("button")}
            </Button>
          )
        }}
        setCurrentValue={setValue}
        currentValue={value}
        isLoading={loading}
        full
        options={data}
        isRequred
        onChange={handleChangeSearch}
        handleOptionClick={handleOptionClick}
      />
    </form>
  );
};

export { MainSearch };
