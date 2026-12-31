"use client";

import { Button } from "@/componets/atoms/Button";
import { Icon } from "@/componets/atoms/Icon";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

import { useOrderList } from "@/hooks/useOrderView";
import { subscribeAccountChange } from "@/lib/accountChanges";
import type { OrderFilter, OrderList } from "@/lib/orderView";
import { Link } from "@/utils/navigation";

import { OrderDialog } from "../OrderDialog";
import {
  linkClass,
  Money,
  OrderStatus,
  OrderTime,
  pricePending,
  Settlement,
  ReadError
} from "./OrderFacts";
import { RestoreAccess } from "./RestoreAccess";

const filters: OrderFilter[] = ["all", "active", "done", "cancelled"];
type Item = OrderList["items"][number];
type Selected = { ref: string; sessionVersion?: string };

function Summary({ order }: { order: Item }) {
  const t = useTranslations("Orders");
  const { goodsKop, packingKop, totalKop } = order.money;
  const cancelled = order.statusCode === "cancelled";
  return (
    <>
      <span className="flex flex-col items-start gap-1">
        <span className="font-bold">
          {t("number", { number: order.number })}
        </span>
        {order.createdAt && (
          <span className="text-sm">
            <OrderTime at={order.createdAt} />
          </span>
        )}
      </span>
      <OrderStatus order={order} />
      <span className="col-span-2 break-words text-sm md:col-span-1">
        {order.items.length
          ? order.items
              .map(
                ({ name, quantity }) =>
                  (name || t("unnamed")) + (quantity ? " × " + quantity : "")
              )
              .join(", ")
          : t("missingItems")}
        {order.itemCount > order.items.length && (
          <>
            {" "}
            · {t("moreItems", { count: order.itemCount - order.items.length })}
          </>
        )}
        {!cancelled && order.money.packingState === "estimated" && (
          <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            <span>
              {t("packingEstimate")} <Money value={packingKop} />
            </span>
            <span>
              {t("estimatedTotal")} <Money value={totalKop} />
            </span>
          </span>
        )}
        {!cancelled && order.money.packingState === "unknown" && (
          <span className="block">{t("packingUnknown")}</span>
        )}
        {packingKop !== null && !pricePending(order.money) && (
          <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            <span>
              {t("goods")} <Money value={goodsKop} />
            </span>
            <span>
              {t("packing")} <Money value={packingKop} />
            </span>
          </span>
        )}
        {order.money.paidKop != null && (
          <Settlement money={order.money} cancelled={cancelled} />
        )}
      </span>
      <span className="col-span-2 flex items-center gap-3 font-bold md:col-span-1 md:justify-end">
        <span className="sr-only">
          {t(
            totalKop === null || pricePending(order.money) ? "goods" : "total"
          )}
        </span>
        <Money
          value={pricePending(order.money) ? goodsKop : totalKop ?? goodsKop}
        />
        <Icon
          type="ChevronRightIcon"
          className="h-5 w-5 shrink-0 stroke-black stroke-2"
        />
      </span>
    </>
  );
}

export function OrderHistory({
  sessionVersion,
  accountEnabled
}: {
  sessionVersion?: string;
  accountEnabled?: boolean;
}) {
  const t = useTranslations("Orders");
  const overview = Boolean(sessionVersion);
  const [filter, setFilter] = useState<OrderFilter>("all");
  const [pages, setPages] = useState<string[]>([]);
  const [selected, setSelected] = useState<Selected>();
  const heading = useRef<HTMLHeadingElement>(null);
  const restoreFocus = useRef<string | undefined>(undefined);
  const { data, error, checkedAt, loading, reload } = useOrderList(
    selected
      ? null
      : overview
        ? { kind: "overview", sessionVersion, limit: 4 }
        : { kind: "list", filter, cursor: pages.at(-1) }
  );
  useEffect(
    () =>
      subscribeAccountChange((event) => {
        if (event === "login" || event === "logout") {
          setPages([]);
          setSelected(undefined);
          restoreFocus.current = undefined;
        }
      }),
    []
  );
  useEffect(() => {
    if (
      loading ||
      selected ||
      !restoreFocus.current ||
      data?.items.some((item) => item.ref === restoreFocus.current)
    )
      return;
    restoreFocus.current = undefined;
    heading.current?.focus();
  }, [data, loading, selected]);
  const turn = (next: string[]) => {
    setPages(next);
    heading.current?.focus();
  };
  const close = () => {
    restoreFocus.current = selected?.ref;
    setSelected(undefined);
  };
  const rows = (list: Item[]) => {
    if (!list.length) return null;
    const guest = list[0].guest;
    return (
      <div key={String(guest)}>
        {guest && <h3 className="mb-2 mt-4 font-bold">{t("guest")}</h3>}
        {!guest && data?.items.some((order) => order.guest) && (
          <h3 className="mb-2 mt-4 font-bold">{t("owned")}</h3>
        )}
        <ul className="divide-y divide-secondary border-y border-secondary">
          {list.map((order) => (
            <li key={order.ref}>
              <button
                type="button"
                aria-haspopup="dialog"
                ref={(button) => {
                  if (button && restoreFocus.current === order.ref) {
                    restoreFocus.current = undefined;
                    button.focus({ preventScroll: true });
                    button.scrollIntoView({
                      block: "center",
                      behavior: "instant"
                    });
                  }
                }}
                onClick={() =>
                  setSelected({
                    ref: order.ref,
                    sessionVersion: data?.sessionVersion ?? undefined
                  })
                }
                className="grid w-full scroll-mt-28 grid-cols-2 items-start gap-x-4 gap-y-3 rounded-lg px-1 py-5 text-left focus-visible:outline-2 focus-visible:outline-primary-text md:grid-cols-[1fr_1fr_1.35fr_auto] md:items-center md:px-3 md:hover:bg-custom-accent-base"
              >
                <Summary order={order} />
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  };
  const items = data?.items ?? [];
  const firstGuest = items[0]?.guest ?? false;
  const Heading = overview ? "h2" : "h1";
  const next = data?.nextCursor;
  return (
    <div className="ph-no-capture ph-mask rr-block flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <Heading
          tabIndex={-1}
          ref={heading}
          className={
            overview
              ? "scroll-mt-28 text-base-lg font-bold"
              : "scroll-mt-28 text-4xl font-bold"
          }
        >
          {t(overview ? "activeTitle" : "title")}
          {overview && data && data.activeCount > 0 && (
            <> ({data.activeCount})</>
          )}
        </Heading>
        {overview ? (
          <Link href="/orders" prefetch={false} className={linkClass}>
            {t("allOrders")}
          </Link>
        ) : (
          <button
            type="button"
            className={linkClass}
            disabled={loading}
            onClick={reload}
          >
            {t("reload")}
          </button>
        )}
      </div>
      {!overview && (
        <div
          className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap"
          role="group"
          aria-label={t("filterLabel")}
        >
          {filters.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => {
                setFilter(value);
                setPages([]);
              }}
              className="min-h-11 rounded-lg border border-secondary px-3 py-2 text-sm font-medium aria-pressed:border-black aria-pressed:bg-black aria-pressed:text-white md:px-5 md:text-base md:hover:border-black"
            >
              {t("filter." + value)}
              {value === "active" && data && <> ({data.activeCount})</>}
            </button>
          ))}
        </div>
      )}
      {selected ? (
        <OrderDialog
          orderRef={selected.ref}
          sessionVersion={selected.sessionVersion}
          onClose={close}
        />
      ) : (
        <>
          {error && (
            <ReadError
              error={error}
              checkedAt={checkedAt}
              retry={() =>
                error === "denied" && pages.length ? turn([]) : reload()
              }
            />
          )}
          {loading && (
            <p role="status" className="py-3">
              {t("loading")}
            </p>
          )}
          {data && !items.length && (
            <p role="status" className="py-3">
              {t(
                overview
                  ? "emptyOverview"
                  : filter === "all"
                    ? "empty"
                    : "noMatches"
              )}
            </p>
          )}
          {rows(items.filter((item) => item.guest === firstGuest))}
          {rows(items.filter((item) => item.guest !== firstGuest))}
          {!overview && (pages.length > 0 || next) && (
            <nav
              aria-label={t("pagination")}
              className="flex flex-wrap items-center justify-between gap-3"
            >
              <Button
                color="second"
                type="button"
                disabled={!pages.length || loading}
                onClick={() => turn(pages.slice(0, -1))}
                className="px-4"
              >
                {t("previous")}
              </Button>
              <span role="status">{t("page", { page: pages.length + 1 })}</span>
              <Button
                color="second"
                type="button"
                disabled={!next || loading}
                onClick={() => next && turn([...pages, next])}
                className="px-4"
              >
                {t("next")}
              </Button>
            </nav>
          )}
          {!overview && (
            <RestoreAccess
              open={(ref) => {
                setPages([]);
                setFilter("all");
                setSelected({ ref });
              }}
            />
          )}
          <div className="flex flex-wrap justify-between gap-x-4">
            <Link href="/contacts" className={linkClass}>
              {t("contacts")}
            </Link>
            {!overview && accountEnabled && (data || error) && (
              <Link
                href={
                  data?.sessionVersion
                    ? "/account"
                    : "/account?returnTo=%2Forders"
                }
                prefetch={false}
                className={linkClass}
              >
                {t(data?.sessionVersion ? "account" : "login")}
              </Link>
            )}
          </div>
        </>
      )}
    </div>
  );
}
