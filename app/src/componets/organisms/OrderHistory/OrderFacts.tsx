import { useLocale, useTranslations } from "next-intl";

import type { OrderSummary } from "@/lib/orderView";

export const linkClass =
  "inline-flex min-h-11 items-center font-medium text-primary-text underline underline-offset-4";

export function OrderTime({ at }: { at: string | number }) {
  const locale = useLocale();
  const date = new Date(at);
  return (
    <time className="tabular-nums" dateTime={date.toISOString()}>
      {new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Europe/Kyiv"
      }).format(date)}
    </time>
  );
}

export function Money({ value }: { value: number | null }) {
  const t = useTranslations("Orders");
  const locale = useLocale();
  if (value === null) return <>{t("unknown")}</>;
  const text = new Intl.NumberFormat(locale, {
    minimumFractionDigits: value % 100 ? 2 : 0,
    maximumFractionDigits: 2
  }).format(value / 100);
  return <span className="whitespace-nowrap tabular-nums">{text} ₴</span>;
}

export const pricePending = ({
  packingState,
  packingPending
}: OrderSummary["money"]) =>
  !!packingPending ||
  packingState === "estimated" ||
  packingState === "unknown";

export function Settlement({
  money,
  cancelled = false
}: {
  money: OrderSummary["money"];
  cancelled?: boolean;
}) {
  const t = useTranslations("Orders");
  const pending = !cancelled && pricePending(money);
  const verifying = money.awaitingPaymentVerification;
  return (
    <span className="flex flex-wrap gap-x-4 gap-y-1">
      {pending && <span>{t("pendingAmount")}</span>}
      {verifying && <span>{t("verifyingPayment")}</span>}
      {money.paidKop != null && (!verifying || money.paidKop > 0) && (
        <span>
          {t("paymentReceived")} <Money value={money.paidKop} />
        </span>
      )}
      {!!money.refundedKop && (
        <span>
          {t("paymentReturned")} <Money value={money.refundedKop} />
        </span>
      )}
      {!pending && !verifying && !!money.collectibleKop && (
        <span>
          {t("balanceDue")} <Money value={money.collectibleKop} />
        </span>
      )}
      {!pending && !!money.refundDueKop && (
        <span>
          {t("overpayment")} <Money value={money.refundDueKop} />
        </span>
      )}
    </span>
  );
}

export function OrderStatus({ order }: { order: OrderSummary }) {
  const t = useTranslations("Orders");
  const { progress } = order;
  return (
    <span className="flex flex-col items-start gap-1">
      <span className="font-bold">
        {t("status." + order.statusCode)}
        {order.collecting && <> · {t("status.collecting")}</>}
      </span>
      {order.statusCode === "confirmed" &&
        order.paymentMethod === "transfer" &&
        order.money.paidKop == null &&
        order.money.paid === false && (
          <span>
            {t("bankTransfer")} · {t("unpaid")}
          </span>
        )}
      {progress && progress.delivered !== null && (
        <span className="tabular-nums">
          {t("received", {
            delivered: progress.delivered,
            total: progress.total
          })}
        </span>
      )}
      {progress?.problem && (
        <span className="font-medium">{t("parcel." + progress.problem)}</span>
      )}
      {order.trackingCheckedAt && !("parcels" in order) && (
        <span className="text-sm">
          {t("checked")} <OrderTime at={order.trackingCheckedAt} />
        </span>
      )}
    </span>
  );
}

export function ReadError({
  error,
  checkedAt,
  retry
}: {
  error: "denied" | "failed";
  checkedAt?: number;
  retry: () => void;
}) {
  const t = useTranslations("Orders");
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-x-4 py-2"
    >
      <p>
        {t(error)}
        {checkedAt && (
          <>
            {" "}
            {t("lastRead")} <OrderTime at={checkedAt} />
          </>
        )}
      </p>
      <button type="button" className={linkClass} onClick={retry}>
        {t("retry")}
      </button>
    </div>
  );
}
