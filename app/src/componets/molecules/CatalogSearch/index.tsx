"use client";

import { Icon } from "@/componets/atoms/Icon";
import clsx from "clsx";
import { useLocale, useTranslations } from "next-intl";
import { type FC, useCallback, useEffect, useRef } from "react";

import { type NavBlock, type NavMatch } from "@/lib/catalogNav";
import {
  trackCatalogMenuSearch,
  trackCategoryNavClick
} from "@/lib/storefrontAnalytics";
import { Link } from "@/utils/navigation";

const SEARCH_REPORT_DELAY = 800;

export const scheduleSearchReport = (length: number, results: number) => {
  let sent = false;
  const flush = () => {
    if (sent) return;
    sent = true;
    clearTimeout(timer);
    trackCatalogMenuSearch(length, results);
  };
  const timer = setTimeout(flush, SEARCH_REPORT_DELAY);
  const cancel = () => {
    sent = true;
    clearTimeout(timer);
  };
  return { flush, cancel };
};

export const useSearchReport = (query: string, results: number) => {
  const pending = useRef<(() => void) | null>(null);
  useEffect(() => {
    const length = query.trim().length;
    if (!length) return;
    const report = scheduleSearchReport(length, results);
    pending.current = report.flush;
    return () => {
      report.cancel();
      pending.current = null;
    };
  }, [query, results]);
  return useCallback(() => pending.current?.(), []);
};

interface FieldProps {
  value: string;
  onChange: (value: string) => void;
  className?: string;
}

const CatalogSearchField: FC<FieldProps> = ({ value, onChange, className }) => {
  const t = useTranslations("Nav.catalog");
  const tA11y = useTranslations("A11y");
  return (
    <div className={clsx("relative", className)}>
      <Icon
        type="SearchIcon"
        className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 fill-secondary-base"
      />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={t("search")}
        aria-label={t("search")}
        autoComplete="off"
        enterKeyHint="search"
        className="h-11 w-full rounded-xl bg-custom-accent-base pl-10 pr-10 text-base text-black placeholder:text-secondary-base outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-text [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label={tA11y("clear")}
          className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center"
        >
          <Icon type="CloseIcon" className="h-4 w-4 fill-black" />
        </button>
      )}
    </div>
  );
};

interface ResultsProps {
  matches: NavMatch[];
  block: NavBlock;
  onSelect: () => void;
  className?: string;
  linkClassName?: string;
}

const CatalogSearchResults: FC<ResultsProps> = ({
  matches,
  block,
  onSelect,
  className,
  linkClassName
}) => {
  const t = useTranslations("Nav.catalog");
  const locale = useLocale();
  if (!matches.length) {
    return (
      <p role="status" className="py-4 text-base text-secondary-base">
        {t("empty")}
      </p>
    );
  }
  return (
    <ul className={className}>
      {matches.map(({ item, section }, index) => (
        <li key={item.link}>
          <Link
            href={item.link}
            onClick={() => {
              trackCategoryNavClick(block, item.link, index + 1, locale);
              onSelect();
            }}
            className={linkClassName}
          >
            <span className="text-black">{item.name}</span>
            {item !== section && (
              <span className="block text-xs font-normal text-secondary-base">
                {section.name}
              </span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
};

export { CatalogSearchField, CatalogSearchResults };
