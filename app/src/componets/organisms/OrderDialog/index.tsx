"use client";

import { Modal } from "@/componets/atoms/Modal";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef } from "react";

import { useOrderView } from "@/hooks/useOrderView";
import { orderAccessKey } from "@/lib/orderClient";
import type { OrderView } from "@/lib/orderView";
import { Link } from "@/utils/navigation";

import {
  Money,
  OrderStatus,
  OrderTime,
  pricePending,
  Settlement,
  ReadError,
  linkClass
} from "../OrderHistory/OrderFacts";
import { OrderActions } from "./OrderActions";
import { OrderProposal } from "./OrderProposal";
import { TransferDetails } from "./TransferDetails";

const sectionClass = "flex flex-col gap-3 border-t border-secondary pt-5";
const headingClass = "text-base-lg font-bold";

function Lines({ items }: { items: OrderView["items"] }) {
  const t = useTranslations("Orders");
  return items.length ? (
    <ul className="divide-y divide-secondary">
      {items.map((line, index) => (
        <li
          key={index}
          className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3"
        >
          <div className="min-w-0 flex-1 basis-40">
            <p className="break-words font-medium">
              {line.name || t("unnamed")}
            </p>
            <p className="mt-1 text-sm tabular-nums">
              {line.quantity ?? t("unknown")} × <Money value={line.unitKop} />
              {line.discount !== null && line.discount > 0 && (
                <> · {t("discount", { rate: line.discount })}</>
              )}
            </p>
          </div>
          <span className="font-medium">
            <Money value={line.lineKop} />
          </span>
        </li>
      ))}
    </ul>
  ) : (
    <p>{t("missingItems")}</p>
  );
}

function Totals({ order }: { order: OrderView }) {
  const t = useTranslations("Orders");
  const { money, paymentMethod } = order;
  const cancelled = order.statusCode === "cancelled";
  const row = "flex flex-wrap justify-between gap-x-4 gap-y-1";
  return (
    <dl className="flex flex-col gap-2">
      {money.savingsKop !== null && money.savingsKop > 0 && (
        <div className={row}>
          <dt>{t("savings")}</dt>
          <dd>
            <Money value={money.savingsKop} />
          </dd>
        </div>
      )}
      <div className={row + " font-bold"}>
        <dt>{t("goods")}</dt>
        <dd>
          <Money value={money.goodsKop} />
        </dd>
      </div>
      {!cancelled && money.packingState === "estimated" && (
        <>
          <div className={row}>
            <dt>{t("packingEstimate")}</dt>
            <dd>
              <Money value={money.packingKop} />
            </dd>
          </div>
          <div className={row}>
            <dt>{t("estimatedTotal")}</dt>
            <dd>
              <Money value={money.totalKop} />
            </dd>
          </div>
        </>
      )}
      {!cancelled && money.packingState === "unknown" && (
        <div className={row}>
          <dt>{t("packing")}</dt>
          <dd>{t("notCalculated")}</dd>
        </div>
      )}
      {money.packingKop !== null && !pricePending(money) && (
        <div className={row}>
          <dt>{t("packing")}</dt>
          <dd>
            <Money value={money.packingKop} />
          </dd>
        </div>
      )}
      {!pricePending(money) &&
        (money.totalKop !== money.goodsKop || money.packingKop !== null) && (
          <div className={row + " font-bold"}>
            <dt>{t("total")}</dt>
            <dd>
              <Money value={money.totalKop} />
            </dd>
          </div>
        )}
      {order.packing?.previousTotalKop != null &&
        money.totalKop !== null &&
        !pricePending(money) &&
        order.packing.previousTotalKop > money.totalKop && (
          <div className={row}>
            <dt>{t("reducedFrom")}</dt>
            <dd>
              <Money value={order.packing.previousTotalKop} />
            </dd>
          </div>
        )}
      {paymentMethod && (
        <div className={row}>
          <dt>{t("method")}</dt>
          <dd>{t(paymentMethod === "cod" ? "cod" : "bankTransfer")}</dd>
        </div>
      )}
      <div className={row}>
        <dt>{t("payment")}</dt>
        <dd>
          {money.paidKop != null || (!cancelled && pricePending(money)) ? (
            <Settlement money={money} cancelled={cancelled} />
          ) : (
            t(money.paid === null ? "unknown" : money.paid ? "paid" : "unpaid")
          )}
        </dd>
      </div>
      {money.refundedKop == null && money.refund && (
        <div className={row}>
          <dt>{t("refund")}</dt>
          <dd>
            {t(money.refund)}
            {money.refund === "partial" && (
              <>
                {" "}
                · <Money value={money.refundKop} />
              </>
            )}
          </dd>
        </div>
      )}
    </dl>
  );
}

function Delivery({ order }: { order: OrderView }) {
  const t = useTranslations("Orders");
  return (
    <section className={sectionClass}>
      <h3 className={headingClass}>{t("delivery")}</h3>
      <p>{t(order.deliveryType || "unknownDelivery")}</p>
      {order.parcels.length > 0 ? (
        <ul className="divide-y divide-secondary">
          {order.parcels.map(({ slot, ttn, stage, checkedAt }) => (
            <li key={slot} className="flex flex-col gap-1 py-3">
              <div className="flex flex-wrap justify-between gap-x-4 font-medium">
                <span>{t("parcel.number", { slot })}</span>
                <span>{t("parcel." + stage)}</span>
              </div>
              {ttn && (
                <p>
                  {t("ttn")}{" "}
                  <span className="select-all tabular-nums">{ttn}</span>
                </p>
              )}
              {checkedAt && (
                <p className="text-sm">
                  {t("checked")} <OrderTime at={checkedAt} />
                </p>
              )}
            </li>
          ))}
        </ul>
      ) : (
        order.statusCode === "shipped" && (
          <p>
            {t(order.trackingCheckedAt ? "parcel.pending" : "parcel.missing")}
          </p>
        )
      )}
    </section>
  );
}

function Timeline({ events }: { events: OrderView["timeline"] }) {
  const t = useTranslations("Orders");
  if (!events.length) return null;
  return (
    <section className={sectionClass}>
      <h3 className={headingClass}>{t("events")}</h3>
      <ol className="flex flex-col gap-4">
        {events.map(
          ({ eventId, at, kind, statusCode, source, name, quantity }) => (
            <li
              key={eventId}
              className="grid gap-1 sm:grid-cols-[12rem_minmax(0,1fr)]"
            >
              <span className="text-sm">
                <OrderTime at={at} />
              </span>
              <div className="break-words">
                <p className="font-medium">
                  {kind === "status" && statusCode
                    ? t("status." + statusCode)
                    : t("event." + kind)}
                  {kind === "created" && statusCode && (
                    <> · {t("status." + statusCode)}</>
                  )}
                  {name && <> · {name}</>}
                  {quantity && <> × {quantity}</>}
                </p>
                {source && <p className="text-sm">{t("source." + source)}</p>}
              </div>
            </li>
          )
        )}
      </ol>
    </section>
  );
}

export function OrderDialog({
  orderRef,
  sessionVersion,
  onClose,
  onNavigate = onClose
}: {
  orderRef: string;
  sessionVersion?: string;
  onClose: () => void;
  onNavigate?: () => void;
}) {
  const title = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const lastFocus = useRef<Element | null>(null);
  const t = useTranslations("Orders");
  const {
    data: order,
    loading,
    checkedAt,
    error,
    reload,
    verifyingDecision,
    verifyDecision,
    verifyTransfer,
    deny
  } = useOrderView(orderRef, sessionVersion);
  useEffect(() => {
    const previous = lastFocus.current;
    if (
      !loading &&
      previous &&
      !previous.isConnected &&
      document.visibilityState !== "hidden" &&
      document.activeElement === document.body
    ) {
      lastFocus.current = null;
      heading.current?.focus();
    }
  }, [order, error, loading]);
  return (
    <Modal
      open
      onClose={onClose}
      labelledBy={title}
      classes={{
        wrapper: "ph-no-capture ph-mask rr-block",
        container: "max-w-2xl md:!max-h-[90dvh] text-base text-primary-content"
      }}
    >
      <div
        className="flex flex-col gap-5"
        onFocusCapture={(event) => {
          lastFocus.current = event.target;
        }}
      >
        <Modal.Header
          onClose={onClose}
          classes={{ close: "p-2.5", wrapperHeader: "pr-10" }}
        >
          <h2
            id={title}
            tabIndex={-1}
            ref={heading}
            className="text-2xl font-bold"
          >
            {order ? t("number", { number: order.number }) : t("detail")}
          </h2>
          {order?.createdAt && (
            <p className="mt-1 text-sm">
              <OrderTime at={order.createdAt} />
            </p>
          )}
        </Modal.Header>
        {error && (
          <ReadError error={error} checkedAt={checkedAt} retry={reload} />
        )}
        {!order && loading && <p role="status">{t("loading")}</p>}
        {order && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl bg-custom-accent-base px-4 py-3">
              <span role="status">
                <OrderStatus order={order} />
              </span>
              <button
                className={linkClass}
                type="button"
                aria-disabled={loading}
                onClick={reload}
              >
                {t(loading ? "checking" : "reload")}
              </button>
            </div>
            {order.cancelReason && <p>{t(order.cancelReason)}</p>}
            {order.archived && <p className="text-sm">{t("archived")}</p>}
            {order.guest && <p className="text-sm">{t("guest")}</p>}
            {order.updatedAt && (
              <p className="text-sm">
                {t("updated")} <OrderTime at={order.updatedAt} />
              </p>
            )}
            <Delivery order={order} />
            <section className={sectionClass}>
              <h3 className={headingClass}>{t("items")}</h3>
              <Lines items={order.items} />
              <Totals order={order} />
              {order.active &&
                order.statusCode !== "shipped" &&
                order.packing &&
                !order.proposal &&
                !(
                  order.packing.pending &&
                  ["decline", "change"].includes(order.packing.decision ?? "")
                ) &&
                (order.packing.pending || !order.packing.checked) && (
                  <p role="status">
                    {t(
                      order.packing.pending
                        ? "packingOnHold"
                        : "waitingForCheck"
                    )}
                  </p>
                )}
              {order.originalItems.length > 0 && (
                <details>
                  <summary className="cursor-pointer py-3 font-medium">
                    {t("original")}
                  </summary>
                  <Lines items={order.originalItems} />
                </details>
              )}
            </section>
          </>
        )}
        {(verifyingDecision || (order && !order.archived && !order.guest)) && (
          <OrderProposal
            key={orderRef + ":" + sessionVersion}
            order={order}
            readOnly={Boolean(error)}
            sessionVersion={sessionVersion}
            reload={verifyDecision}
            deny={deny}
          />
        )}
        {order && (
          <>
            {!error && order.transfer && (
              <TransferDetails
                key={[
                  order.ref,
                  order.revision,
                  order.transfer.sessionVersion,
                  order.transfer.amountKop
                ].join(":")}
                order={order}
                deny={deny}
                reload={reload}
              />
            )}
            <Timeline events={order.timeline} />
            <OrderActions
              key={
                (order.guest ? order.ref : order.contentRevision) +
                ":" +
                orderAccessKey(order)
              }
              order={order}
              sessionVersion={sessionVersion}
              deny={deny}
              verifyTransfer={verifyTransfer}
              reload={reload}
            />
          </>
        )}
        <footer className="flex flex-wrap justify-between gap-x-5 border-t border-secondary pt-3">
          <Link href="/contacts" className={linkClass} onClick={onNavigate}>
            {t("contacts")}
          </Link>
          <button type="button" onClick={onClose} className={linkClass}>
            {t("close")}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
