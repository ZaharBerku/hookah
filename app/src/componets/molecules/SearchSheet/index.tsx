"use client";

import { Icon, Modal } from "@/componets/atoms";
import { Price } from "@/componets/molecules/Price";
import { useTranslations } from "next-intl";
import {
  FormEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState
} from "react";

import {
  OPEN_SEARCH_EVENT,
  pushRecentSearch,
  readRecentSearches,
  writeRecentSearches
} from "@/lib/mobileUi";
import { trackSearch } from "@/lib/storefrontAnalytics";
import { Link, useRouter } from "@/utils/navigation";

import { useProductSearch } from "../MainSearch/useProductSearch";
import { isSecretArticle, SecretArticleLink } from "../SecretArticle";

const SECTIONS = [
  { key: "hookah", href: "/hookah" },
  { key: "flasks", href: "/accessory/kolbi" },
  { key: "bowls", href: "/accessory/chasha" },
  { key: "coal", href: "/coal" },
  { key: "swipe", href: "/tobacco" }
] as const;

const SearchSheet = () => {
  const t = useTranslations("SearchSheet");
  const tSearch = useTranslations("Home.Header.Search");
  const titleId = useId();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const focusInput = useCallback((input: HTMLInputElement | null) => {
    inputRef.current = input;
    input?.focus({ preventScroll: true });
  }, []);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [recent, setRecent] = useState<string[]>([]);
  const secret = isSecretArticle(value);
  const { data, loading, search, cancel } = useProductSearch();

  useEffect(() => {
    const show = () => {
      setRecent(readRecentSearches());
      setOpen(true);
    };
    window.addEventListener(OPEN_SEARCH_EVENT, show);
    return () => window.removeEventListener(OPEN_SEARCH_EVENT, show);
  }, []);

  const close = () => {
    setOpen(false);
    setValue("");
    cancel();
  };

  const remember = (term: string) => {
    const next = pushRecentSearch(readRecentSearches(), term);
    writeRecentSearches(next);
    setRecent(next);
  };

  const change = (next: string) => {
    setValue(next);
    search(isSecretArticle(next) ? next.trim() : next);
  };

  const submit = (term: string) => {
    const query = term.trim();
    if (!query) return;
    trackSearch(query);
    remember(query);
    router.push(`/search?${new URLSearchParams({ search: query })}`);
    close();
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (secret) return submit(value);
    const input = inputRef.current;
    input?.blur();
    input
      ?.closest<HTMLElement>('[role="dialog"]')
      ?.focus({ preventScroll: true });
  };

  const clearRecent = () => {
    writeRecentSearches([]);
    setRecent([]);
  };

  const typed = value.trim().length > 0;

  return (
    <Modal
      open={open}
      onClose={close}
      labelledBy={titleId}
      avoidKeyboard
      classes={{
        wrapper: "h-[var(--sheet-height)]",
        container: "flex flex-col gap-4 w-full max-w-2xl !h-full !max-h-full"
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id={titleId} className="text-xl font-bold text-black">
          {t("title")}
        </h2>
        <button
          type="button"
          onClick={close}
          aria-label={t("close")}
          className="flex h-11 w-11 items-center justify-center rounded-full"
        >
          <Icon type="CloseIcon" className="h-6 w-6 fill-black" />
        </button>
      </div>
      <form role="search" onSubmit={handleSubmit} className="flex gap-2">
        <label htmlFor={inputId} className="sr-only">
          {tSearch("placeholder")}
        </label>
        <div className="relative flex-1">
          <input
            id={inputId}
            ref={focusInput}
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            value={value}
            onChange={(event) => change(event.target.value)}
            placeholder={tSearch("placeholder")}
            className="h-12 w-full rounded-md border border-light-dark-secondary pl-3 pr-11 text-base outline-none focus-visible:border-primary-text [&::-webkit-search-cancel-button]:hidden"
          />
          {value && (
            <button
              type="button"
              onClick={() => change("")}
              aria-label={t("clear")}
              className="absolute right-0 top-0 flex h-12 w-11 items-center justify-center"
            >
              <Icon type="CloseIcon" className="h-4 w-4 fill-black" />
            </button>
          )}
        </div>
      </form>
      <div className="-mx-2 min-h-24 flex-1 overflow-y-auto overscroll-contain px-2">
        {typed ? (
          <>
            {secret && <SecretArticleLink onClick={close} />}
            {loading ? (
              <div className="flex justify-center py-10">
                <Icon type="SpinnerIcon" className="h-10 w-10 animate-spin" />
              </div>
            ) : data.length ? (
              <ul className="flex flex-col">
                {data.map((option) => (
                  <li key={option.value}>
                    <Link
                      href={option.value}
                      onClick={close}
                      className="flex min-h-[64px] items-center gap-3 border-b border-black border-opacity-10 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-text"
                    >
                      {option.image && (
                        <img
                          src={option.image}
                          alt=""
                          width={48}
                          height={48}
                          loading="lazy"
                          decoding="async"
                          className="h-12 w-12 shrink-0 object-contain"
                        />
                      )}
                      <div className="flex min-w-0 flex-col">
                        <span className="line-clamp-2 text-sm font-bold">
                          {option.label}
                        </span>
                        {option.price !== undefined && (
                          <Price
                            price={option.price}
                            discount={option.discount ?? 0}
                            weight={option.weight}
                            className="!text-base"
                          />
                        )}
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              !secret && (
                <p className="py-10 text-center">{tSearch("nothingFound")}</p>
              )
            )}
          </>
        ) : (
          <div className="flex flex-col gap-6">
            {recent.length > 0 && (
              <section className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold">{t("recent")}</h3>
                  <button
                    type="button"
                    onClick={clearRecent}
                    className="min-h-[44px] text-sm underline"
                  >
                    {t("clearRecent")}
                  </button>
                </div>
                <ul className="flex flex-col">
                  {recent.map((term) => (
                    <li key={term}>
                      <button
                        type="button"
                        onClick={() => submit(term)}
                        className="flex min-h-[44px] w-full items-center gap-3 text-left"
                      >
                        <Icon
                          type="SearchIcon"
                          className="h-4 w-4 shrink-0 fill-current"
                        />
                        <span className="truncate">{term}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <section className="flex flex-col gap-2">
              <h3 className="font-bold">{t("popular")}</h3>
              <ul className="flex flex-wrap gap-2">
                {SECTIONS.map((section) => (
                  <li key={section.key}>
                    <Link
                      href={section.href}
                      onClick={close}
                      className="flex min-h-[44px] items-center rounded-full border border-secondary px-4 text-sm font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-text"
                    >
                      {t(`sections.${section.key}`)}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}
      </div>
      {typed && (
        <button
          type="button"
          onClick={() => submit(value)}
          className="flex h-12 w-full shrink-0 items-center justify-center rounded-md bg-primary font-bold text-black md:hover:bg-primary-hover"
        >
          {t("allResults")}
        </button>
      )}
    </Modal>
  );
};

export { SearchSheet };
