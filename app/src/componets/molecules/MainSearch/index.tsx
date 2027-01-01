"use client";

import { Button, Icon } from "@/componets/atoms";
import { Autocomplete } from "@/componets/molecules";
import { useTranslations } from "next-intl";
import {
  ChangeEvent,
  FormEvent,
  KeyboardEvent,
  useMemo,
  useRef,
  useState
} from "react";

import { openSearchSheet } from "@/lib/mobileUi";
import { trackSearch } from "@/lib/storefrontAnalytics";
import { useRouter } from "@/utils/navigation";
import { OptionsType } from "@/utils/types";

import { assemblyPath, isSecretArticle, SecretArticle } from "../SecretArticle";
import { useProductSearch } from "./useProductSearch";

const MainSearch = () => {
  const t = useTranslations("Home.Header.Search");
  const tA11y = useTranslations("A11y");
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);
  const { data, loading, search } = useProductSearch();

  const secret = isSecretArticle(value);
  const options = useMemo(
    () =>
      secret
        ? [
            { label: "№ 000", value: assemblyPath, content: <SecretArticle /> },
            ...(loading ? [] : data)
          ]
        : data,
    [data, loading, secret]
  );

  const handleOptionClick = (option: OptionsType) => {
    router.push(option.value);
    setValue("");
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (value) {
      const term = secret ? value.trim() : value;
      trackSearch(term);
      const query = new URLSearchParams({ search: term }).toString();
      router.push(`/search?${query}`);
      setValue("");
      setOpen(false);
    }
  };

  const handleChangeSearch = (event: ChangeEvent<HTMLInputElement>) => {
    const term = event.target.value;
    search(isSecretArticle(term) ? term.trim() : term);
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
    <>
      <button
        type="button"
        onClick={openSearchSheet}
        aria-haspopup="dialog"
        className="flex h-12 w-full items-center gap-3 rounded-md border border-light-dark-secondary px-3 text-left text-base text-secondary-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-text md:hidden"
      >
        <Icon type="SearchIcon" className="h-5 w-5 shrink-0 fill-current" />
        <span className="truncate">{t("placeholder")}</span>
      </button>
      <form
        ref={formRef}
        role="search"
        className="w-full relative hidden md:block"
        noValidate={false}
        onSubmit={handleSubmit}
      >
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
          isLoading={loading && !secret}
          full
          options={options}
          isRequred
          onChange={handleChangeSearch}
          handleOptionClick={handleOptionClick}
        />
      </form>
    </>
  );
};

export { MainSearch };
