"use client";

import { Icon, Modal, Portal } from "@/componets/atoms";
import { useTranslations } from "next-intl";
import { type FC, type ReactNode, useId } from "react";

import type { OptionsType } from "@/utils/types";

interface PickerSheetProps {
  title: string;
  searchLabel: string;
  search: string;
  onSearch: (value: string) => void;
  onClose: () => void;
  options: OptionsType[];
  selected?: string;
  onSelect: (option: OptionsType) => void;
  isLoading?: boolean;
  loadingText?: string;
  empty?: ReactNode;
  caption?: string;
  leading?: ReactNode;
}

const PickerSheet: FC<PickerSheetProps> = ({
  title,
  searchLabel,
  search,
  onSearch,
  onClose,
  options,
  selected,
  onSelect,
  isLoading,
  loadingText,
  empty,
  caption,
  leading
}) => {
  const t = useTranslations("A11y");
  const titleId = useId();
  const inputId = useId();

  return (
    <Portal>
      <Modal
        open
        onClose={onClose}
        labelledBy={titleId}
        classes={{
          wrapper: "ph-no-capture",
          container:
            "flex flex-col gap-4 w-full max-w-2xl !h-[90dvh] !max-h-[90dvh] !overflow-hidden"
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="text-xl font-bold text-black">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("close")}
            className="flex h-11 w-11 items-center justify-center rounded-full"
          >
            <Icon type="CloseIcon" className="h-6 w-6 fill-black" />
          </button>
        </div>
        <div className="relative">
          <label htmlFor={inputId} className="sr-only">
            {searchLabel}
          </label>
          <input
            id={inputId}
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            placeholder={searchLabel}
            className="h-12 w-full rounded-md border border-light-dark-secondary pl-3 pr-11 text-base text-black outline-none focus-visible:border-primary-text [&::-webkit-search-cancel-button]:hidden"
          />
          {search && (
            <button
              type="button"
              onClick={() => onSearch("")}
              aria-label={t("clear")}
              className="absolute right-0 top-0 flex h-12 w-11 items-center justify-center"
            >
              <Icon type="CloseIcon" className="h-4 w-4 fill-black" />
            </button>
          )}
        </div>
        <div className="-mx-2 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-2">
          {leading}
          {isLoading ? (
            <p
              role="status"
              aria-label={loadingText ? undefined : t("loading")}
              className="flex items-center justify-center gap-2 py-8 text-black"
            >
              <Icon
                type="SpinnerIcon"
                className="h-6 w-6 shrink-0 animate-spin"
              />
              {loadingText}
            </p>
          ) : options.length ? (
            <>
              {caption && (
                <h3 className="pt-2 text-sm font-bold text-black text-opacity-60">
                  {caption}
                </h3>
              )}
              <ul className="flex flex-col">
                {options.map((option) => (
                  <li key={option.value}>
                    <button
                      type="button"
                      aria-current={
                        option.label === selected ? "true" : undefined
                      }
                      onClick={() => onSelect(option)}
                      className="flex min-h-[52px] w-full items-center justify-between gap-3 border-b border-black border-opacity-10 py-2 text-left text-base text-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-text"
                    >
                      <span>{option.label}</span>
                      {option.label === selected && (
                        <Icon
                          type="CheckIcon"
                          className="h-4 w-4 shrink-0 fill-primary-text"
                        />
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <div role="status" className="py-6 text-center text-black">
              {empty}
            </div>
          )}
        </div>
      </Modal>
    </Portal>
  );
};

export { PickerSheet };
