"use client";

import { observePartRows } from "@/componets/organisms/CompatibleParts/observePartRows";
import clsx from "clsx";
import { observer } from "mobx-react-lite";
import { useLocale, useTranslations } from "next-intl";
import { MouseEvent, useEffect, useId, useRef, useState } from "react";

import { useMediaQuery, useStores } from "@/hooks";
import {
  type CompanionList,
  trackCompanionAdd,
  trackCompanionImpression,
  trackCompanionSelect
} from "@/lib/cartAnalytics";
import {
  cartLinesOf,
  fetchCartPageItems,
  fetchStripItems,
  pickCartPageItems,
  pickStripItems
} from "@/lib/cartStrip";
import type { Companion } from "@/lib/companionProducts";
import { calculeteAmountWithDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";
import Link from "@/utils/navigation/link";

const ADDED_MS = 1500;
const SCROLLS_QUERY = "(max-width: 767px)";

interface CartCompanionStripProps {
  compositeId: string;
  onNavigate?: () => void;
}

interface CompanionStripOptions {
  items: Companion[];
  list: CompanionList;
  pick: (items: Companion[], cartIds: string[]) => Companion[];
  heading: string;
  onNavigate?: () => void;
}

const isPlainClick = (event: MouseEvent) =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

export const CartCompanionStrip = observer(
  ({ compositeId, onNavigate }: CartCompanionStripProps) => {
    const locale = useLocale();
    const t = useTranslations("CompanionProducts");
    const [items, setItems] = useState<Companion[]>([]);

    useEffect(() => {
      const controller = new AbortController();
      fetchStripItems(locale, compositeId, controller.signal).then((result) => {
        if (!controller.signal.aborted) setItems(result);
      });
      return () => controller.abort();
    }, [locale, compositeId]);

    return useCompanionStrip({
      items,
      list: "companions_cart",
      pick: (all, cartIds) => pickStripItems(all, cartIds, compositeId),
      heading: t("heading"),
      onNavigate
    });
  }
);

export const CartPageCompanions = observer(() => {
  const locale = useLocale();
  const t = useTranslations("CompanionProducts");
  const { cart } = useStores();
  const [items, setItems] = useState<Companion[]>([]);
  const idsKey = Object.keys(cart.selectedProducts).join(",");

  useEffect(() => {
    let current = true;
    const ids = idsKey ? idsKey.split(",") : [];
    fetchCartPageItems(locale, ids).then((result) => {
      if (current) setItems(result);
    });
    return () => {
      current = false;
    };
  }, [locale, idsKey]);

  return useCompanionStrip({
    items,
    list: "companions_cart_page",
    pick: (all, cartIds) =>
      pickCartPageItems(all, cartLinesOf(cart, cartIds, all)),
    heading: t("cartPageHeading")
  });
});

/** Shared strip body; its callers are observers, so cart changes re-render it. */
function useCompanionStrip({
  items,
  list,
  pick,
  heading: title,
  onNavigate
}: CompanionStripOptions) {
  const t = useTranslations("CompanionProducts");
  const { cart } = useStores();
  const headingId = useId();
  const scrolls = useMediaQuery(SCROLLS_QUERY);
  const onCartPage = list === "companions_cart_page";
  const latest = useRef<Companion[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLUListElement>(null);
  const timers = useRef<number[]>([]);
  const seen = useRef(false);
  const [added, setAdded] = useState<string[]>([]);

  useEffect(
    () => () => timers.current.forEach((id) => window.clearTimeout(id)),
    []
  );

  const cartIds = Object.keys(cart.selectedProducts).filter(
    (id) => !added.includes(id)
  );
  const visible = pick(items, cartIds);
  const shown = visible.length > 0;

  useEffect(() => {
    latest.current = visible;
  });

  useEffect(() => {
    if (seen.current || !shown) return;
    const report = () => {
      seen.current = true;
      trackCompanionImpression(latest.current, list);
    };
    // The cart page block can sit below the fold; the modal strip is on screen once shown.
    if (!onCartPage) return report();
    if (!rows.current || typeof IntersectionObserver === "undefined") return;
    return observePartRows(rows.current, report);
  }, [shown, list, onCartPage]);

  if (!visible.length) return null;

  const handleAdd = (item: Companion, index: number) => {
    if (added.includes(item.compositeId)) return;
    setAdded((ids) => [...ids, item.compositeId]);
    cart.addProductToCart({
      attributes: {
        compositeId: item.compositeId,
        name: item.name,
        price: item.price,
        discount: item.discount
      }
    });
    trackCompanionAdd(cart, item, index, list);
    cart.refetchProductsInTheCart({ quiet: true });
    timers.current.push(
      window.setTimeout(() => {
        const card = scroller.current?.querySelector(
          `[data-companion="${CSS.escape(item.compositeId)}"]`
        );
        if (card?.contains(document.activeElement)) {
          const target = scroller.current?.hasAttribute("tabindex")
            ? scroller.current
            : heading.current;
          target?.focus({ preventScroll: true });
        }
        setAdded((ids) => ids.filter((id) => id !== item.compositeId));
      }, ADDED_MS)
    );
  };

  return (
    <section
      aria-labelledby={headingId}
      className={
        onCartPage
          ? "rounded-3xl border border-black border-opacity-10 px-4 py-3 md:px-6 md:py-5"
          : "border-b border-black border-opacity-10 pb-4 mb-4 md:pb-6 md:mb-6"
      }
    >
      <h3
        ref={heading}
        id={headingId}
        tabIndex={-1}
        className="mb-3 font-bold text-primary-text focus:outline-none"
      >
        {title}
      </h3>
      <div
        ref={scroller}
        {...(scrolls && {
          role: "region",
          "aria-labelledby": headingId,
          tabIndex: 0
        })}
        className="-mx-2 overflow-x-auto px-2 pb-1 snap-x snap-mandatory rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-text md:overflow-visible"
      >
        <ul ref={rows} className="flex gap-3 md:grid md:grid-cols-2">
          {visible.map((item, index) => {
            const discount = item.discount ?? 0;
            const isAdded = added.includes(item.compositeId);
            return (
              <li
                key={item.compositeId}
                data-companion={item.compositeId}
                className={clsx(
                  "flex shrink-0 snap-start items-center rounded-lg border border-secondary p-2 text-primary-content md:w-auto",
                  onCartPage ? "w-[14rem] gap-2" : "w-[16rem] gap-3"
                )}
              >
                {item.imageUrl && (
                  <img
                    src={item.imageUrl}
                    alt=""
                    width={onCartPage ? 48 : 56}
                    height={onCartPage ? 48 : 56}
                    loading="lazy"
                    decoding="async"
                    className={clsx(
                      "shrink-0 object-contain",
                      onCartPage ? "h-12 w-12" : "h-[56px] w-[56px]"
                    )}
                  />
                )}
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <Link
                    href={item.href}
                    onClick={(event) => {
                      trackCompanionSelect(item, index, list);
                      if (isPlainClick(event)) onNavigate?.();
                    }}
                    className="line-clamp-2 break-words text-sm font-bold leading-snug underline decoration-secondary underline-offset-2 hover:decoration-primary-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-text"
                  >
                    {item.name}
                  </Link>
                  <span className="flex flex-col text-sm leading-tight">
                    <span className="font-bold">
                      ₴{calculeteAmountWithDiscount(item.price, discount)}
                    </span>
                    {discount > 0 && (
                      <del className="text-[0.8125rem] text-secondary-base">
                        ₴{item.price}
                      </del>
                    )}
                  </span>
                </span>
                <button
                  type="button"
                  aria-label={
                    isAdded ? undefined : t("add", { name: item.name })
                  }
                  aria-disabled={isAdded || undefined}
                  onClick={() => handleAdd(item, index)}
                  className={clsx(
                    "flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full px-3 font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-text",
                    isAdded
                      ? "cursor-default bg-secondary text-sm text-primary-content"
                      : "bg-primary text-lg text-black md:hover:bg-primary-hover"
                  )}
                >
                  {isAdded ? (
                    t("added")
                  ) : (
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      className="h-6 w-6"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2.5}
                      strokeLinecap="round"
                    >
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      <p aria-live="polite" className="sr-only">
        {added.length ? t("added") : ""}
      </p>
    </section>
  );
}
