"use client";

import { Icon } from "@/componets/atoms/Icon";
import { Modal } from "@/componets/atoms/Modal";
import { Portal } from "@/componets/atoms/Portal";
import clsx from "clsx";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { ChangeEvent, FC, useId, useState, useSyncExternalStore } from "react";

import { parseFilterParams } from "@/utils/catalog/filters";
import {
  DEFAULT_SORT,
  SORT_OPTIONS,
  SORT_PARAM,
  type SortOption,
  currentSort,
  parseSort
} from "@/utils/catalog/sort";

const SORT_EVENT = "catalog-sort-change";

const subscribe = (onChange: () => void) => {
  window.addEventListener("popstate", onChange);
  window.addEventListener(SORT_EVENT, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(SORT_EVENT, onChange);
  };
};

interface SortControlProps {
  fetchFilterProduct: (values?: any) => unknown;
}

const useListSort = (
  fetchFilterProduct: SortControlProps["fetchFilterProduct"]
) => {
  const initialSort = parseSort(useSearchParams().getAll(SORT_PARAM));
  const sort = useSyncExternalStore(subscribe, currentSort, () => initialSort);

  const changeSort = (next: SortOption) => {
    if (next === currentSort()) return;
    const params = new URLSearchParams(window.location.search);
    params.delete("page");
    if (next === DEFAULT_SORT) params.delete(SORT_PARAM);
    else params.set(SORT_PARAM, next);
    const search = params.toString();
    window.history.pushState(
      null,
      "",
      decodeURIComponent(
        `${window.location.pathname}${search ? `?${search}` : ""}`
      )
    );
    window.scrollTo(0, 0);
    window.dispatchEvent(new Event(SORT_EVENT));
    fetchFilterProduct(parseFilterParams(params));
  };

  return { sort, changeSort };
};

const SortSelect: FC<SortControlProps> = ({ fetchFilterProduct }) => {
  const t = useTranslations("Sort");
  const id = useId();
  const { sort, changeSort } = useListSort(fetchFilterProduct);

  return (
    <div className="flex items-center gap-3">
      <label htmlFor={id} className="text-base text-black">
        {t("title")}:
      </label>
      <div className="relative">
        <select
          id={id}
          value={sort}
          onChange={(event: ChangeEvent<HTMLSelectElement>) =>
            changeSort(parseSort(event.target.value))
          }
          className="appearance-none rounded-full border border-black border-opacity-10 bg-white py-2 pl-4 pr-10 text-base text-black outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
        >
          {SORT_OPTIONS.map((option) => (
            <option key={option} value={option}>
              {t(`options.${option}`)}
            </option>
          ))}
        </select>
        <Icon
          type="ChevronDownIcon"
          className="pointer-events-none absolute right-4 top-1/2 h-3 w-3 -translate-y-1/2"
        />
      </div>
    </div>
  );
};

const SortSheetButton: FC<SortControlProps> = ({ fetchFilterProduct }) => {
  const t = useTranslations("Sort");
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const { sort, changeSort } = useListSort(fetchFilterProduct);

  const handleSelect = (option: SortOption) => {
    setOpen(false);
    changeSort(option);
  };

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="px-3 py-1 gap-1 items-center rounded-full flex bg-light"
        onClick={() => setOpen(true)}
      >
        {t("title")}
        <Icon type="ChevronDownIcon" className="w-3 h-3" />
      </button>
      <Portal>
        <Modal
          labelledBy={titleId}
          open={open}
          onClose={() => setOpen(false)}
          classes={{ container: "flex flex-col w-full gap-4 max-w-md" }}
        >
          <Modal.Header onClose={() => setOpen(false)}>
            <h2 id={titleId} className="text-black text-xl font-bold">
              {t("title")}
            </h2>
          </Modal.Header>
          <Modal.Body>
            <div className="flex flex-col">
              {SORT_OPTIONS.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={sort === option}
                  onClick={() => handleSelect(option)}
                  className={clsx(
                    "flex items-center justify-between py-3 text-left text-base border-b border-black border-opacity-10 last:border-none",
                    sort === option
                      ? "font-bold text-primary-text"
                      : "text-black"
                  )}
                >
                  {t(`options.${option}`)}
                  {sort === option && (
                    <Icon
                      type="CheckIcon"
                      className="w-4 h-4 fill-primary-text"
                    />
                  )}
                </button>
              ))}
            </div>
          </Modal.Body>
        </Modal>
      </Portal>
    </>
  );
};

export { SortSelect, SortSheetButton };
