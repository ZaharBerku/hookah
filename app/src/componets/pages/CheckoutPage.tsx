"use client";

import { Typography } from "@/componets/atoms";
import { OrderLimitNotice } from "@/componets/molecules/OrderLimitNotice";
import { ContactForm, OrderAmountSkeleton } from "@/componets/organisms";
import { useFormik } from "formik";
import { when } from "mobx";
import { observer } from "mobx-react-lite";
import { useLocale, useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "react-hot-toast";
import { toFormikValidationSchema } from "zod-formik-adapter";

import { useStores } from "@/hooks";
import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";
import {
  takeCheckoutEntry,
  trackCheckoutEntry,
  trackPurchase
} from "@/lib/cartAnalytics";
import {
  type CheckoutFormValues,
  createCheckoutSchema,
  initialCheckoutValues,
  toOrderContact
} from "@/lib/checkoutForm";
import { formatRetryTime } from "@/lib/retryTime";
import type { CheckoutEntry } from "@/lib/storefrontAnalytics";
import {
  clearPendingOrderKey,
  getLocale,
  prepareOrderAttempt,
  readPendingOrderKey,
  shouldKeepIdempotencyKey
} from "@/utils/helpers";
import {
  type OrderIdentity,
  type PendingOrder,
  readPendingOrder,
  savePendingOrder
} from "@/utils/helpers/pendingOrder";
import { modalNames } from "@/utils/variables";

const ALREADY_ACCEPTED_TOAST_MS = 10_000;
// The server checks stock again when it places the order.
const FRESH_STOCK_MS = 5 * 60_000;

const OrderAmount = dynamic(() => import("../organisms/OrderAmount"), {
  ssr: false,
  loading: () => <OrderAmountSkeleton />
});

interface CheckoutPageProps {
  ordersPaused?: boolean;
}

const CheckoutPage = observer(({ ordersPaused = false }: CheckoutPageProps) => {
  const t = useTranslations();
  const messages = useCheckoutReadMessages();
  const locale = useLocale();
  const { cart, modal } = useStores();
  const { promo } = cart;
  const language = getLocale({ locale: locale as "uk" | "ru" });
  const { refetchProductsInTheCart } = cart;
  const notifyUnavailable = (names: string[]) => {
    toast.error(t("CheckOut.unavailable", { names: names.join(", ") }));
  };
  const notifyUnconfirmed = () => {
    if (promo.blocked && !promo.name && !promo.error)
      toast(messages.applyOrRemove);
    else toast.error(messages.checkTotal);
  };

  const attempt = useRef<PendingOrder | null>(null);
  const isSubmitting = useRef(false);
  const checkoutEntry = useRef<CheckoutEntry | null>(null);
  const [hasPendingOrder, setHasPendingOrder] = useState(false);
  const [paused, setPaused] = useState(ordersPaused);
  const [limitedUntil, setLimitedUntil] = useState<string | null>(null);

  const handleSubmit = async (values: CheckoutFormValues) => {
    if (isSubmitting.current) return;
    isSubmitting.current = true;
    try {
      const pending = attempt.current ?? readPendingOrder();
      const identity = (): OrderIdentity => ({
        items: cart.orderItems,
        promocode: promo.name || undefined,
        promoQuoteId: promo.cost?.quoteId
      });
      const confirmed = pending?.identity ?? identity();
      const context = cart.pricingContext;
      const terms = promo.confirmation;
      const selection = cart.selectedProducts;
      let refreshId = cart.refreshId;
      const matches = () =>
        !promo.syncCookie() &&
        !promo.blocked &&
        !cart.refreshing &&
        !cart.refreshFailed &&
        refreshId === cart.refreshId &&
        selection === cart.selectedProducts &&
        terms === promo.confirmation &&
        context === cart.pricingContext &&
        JSON.stringify(confirmed) === JSON.stringify(identity());
      if (!pending && !matches()) {
        notifyUnconfirmed();
        return;
      }
      const key = await prepareOrderAttempt({
        current: pending?.key ?? null,
        checkStock: async () => {
          if (!cart.refreshedWithin(FRESH_STOCK_MS)) {
            const refresh = refetchProductsInTheCart({ locale: language });
            refreshId = cart.refreshId;
            if (
              (await refresh) === false ||
              refreshId !== cart.refreshId ||
              !(await promo.waitForCheck())
            ) {
              notifyUnconfirmed();
              return false;
            }
          }
          if (cart.hasUnavailableItems) {
            notifyUnavailable(cart.unavailableItems.map(({ name }) => name));
            return false;
          }
          return true;
        }
      });
      if (key === null) return;
      const replayOnly =
        !matches() ||
        cart.hasUnavailableItems ||
        Boolean(pending && (!pending.identity || pending.replayOnly));
      if (!pending && replayOnly) {
        clearPendingOrderKey();
        notifyUnconfirmed();
        return;
      }
      const order =
        pending && !pending.identity
          ? { items: cart.orderItems, promocode: promo.name || undefined }
          : confirmed;
      const sentAt = Date.now();
      const startedAt = replayOnly
        ? Math.min(pending?.startedAt ?? sentAt, sentAt)
        : sentAt;
      attempt.current = { key, identity: order, startedAt, replayOnly };
      savePendingOrder(attempt.current);
      const response = await fetch("/api/sendOrder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...toOrderContact(values),
          idempotencyKey: key,
          locale: language,
          ...order,
          ...(replayOnly && { replayOnly: true })
        })
      });
      const result = (await response.json().catch(() => null)) ?? {};
      setPaused(result.error === "ORDERS_PAUSED");
      const retryTime =
        result.error === "ORDER_LIMIT"
          ? formatRetryTime(result.retryAfterSeconds, locale)
          : null;
      setLimitedUntil(retryTime);
      const keepKey = shouldKeepIdempotencyKey(
        response.status,
        result.error,
        sentAt - startedAt
      );
      if (!keepKey) {
        attempt.current = null;
        clearPendingOrderKey();
      }
      if (response.ok) {
        trackPurchase(result.receipt, cart);
        if (JSON.stringify(cart.orderItems) !== JSON.stringify(order.items)) {
          if (promo.name === order.promocode) promo.edit("");
          toast.error(messages.previousBasketAccepted, {
            duration: ALREADY_ACCEPTED_TOAST_MS
          });
          return;
        }
        cart.clearCart();
        modal.openModal(modalNames.ModalCompletionOrder);
        return;
      }
      if (result.error === "ORDERS_PAUSED") {
        toast.error(t("CheckOut.ordersPaused"), {
          duration: ALREADY_ACCEPTED_TOAST_MS
        });
      } else if (result.error === "OUT_OF_STOCK") {
        const names = (result.items || []).map((item: any) => {
          const name =
            item.name ||
            cart.selectedProducts[item.compositeId]?.attributes.name;
          if (item.missing) cart.removeProductFromCart(item.compositeId);
          return name;
        });
        notifyUnavailable(names.filter(Boolean));
        await refetchProductsInTheCart();
      } else if (result.error === "PROMOCODE_CHANGED") {
        const refresh = refetchProductsInTheCart();
        promo.refreshChanged();
        await refresh;
      } else if (result.error === "PROMOCODE_INVALID") {
        if (promo.name === order.promocode) promo.invalidate();
        toast.error(t("CheckOut.promocodeInvalid"));
      } else if (result.error === "INVALID_ORDER") {
        toast.error(
          t(
            result.fields?.includes("items")
              ? "CheckOut.invalidCart"
              : "CheckOut.invalidContact"
          )
        );
      } else if (retryTime) {
        toast.error(t("CheckOut.orderLimit", { time: retryTime }), {
          duration: ALREADY_ACCEPTED_TOAST_MS
        });
      } else if (result.error === "RATE_LIMITED") {
        toast.error(t("CheckOut.rateLimited"));
      } else if (result.error === "ORDER_CANCELLED") {
        toast.error(t("CheckOut.previousCancelled"));
      } else if (result.error === "ORDER_COMPLETED") {
        toast.error(
          t("CheckOut.previousCompleted", { orderId: result.orderId })
        );
      } else if (result.error === "ORDER_ALREADY_ACCEPTED") {
        toast.error(
          t("CheckOut.previousAccepted", { orderId: result.orderId }),
          {
            duration: ALREADY_ACCEPTED_TOAST_MS
          }
        );
      } else if (result.error === "ORDER_FAILED") {
        toast.error(t("CheckOut.previousFailed"));
      } else if (result.error === "ORDER_NOT_FOUND") {
        toast.error(
          t(keepKey ? "CheckOut.retryShortly" : "CheckOut.previousFailed")
        );
      } else if (result.error === "IDEMPOTENCY_CONFLICT") {
        toast.error(
          t("CheckOut.alreadyAccepted", { orderId: result.orderId }),
          {
            duration: ALREADY_ACCEPTED_TOAST_MS
          }
        );
      } else if (
        result.error === "ORDER_IN_PROGRESS" ||
        result.error === "STOCK_BUSY"
      ) {
        toast.error(t("CheckOut.retryShortly"));
      } else {
        toast.error(
          t(
            response.status >= 500 ? "CheckOut.maybeAccepted" : "CheckOut.error"
          )
        );
      }
    } catch {
      toast.error(
        t(attempt.current ? "CheckOut.maybeAccepted" : "CheckOut.error")
      );
    } finally {
      isSubmitting.current = false;
      setHasPendingOrder(attempt.current !== null);
    }
  };

  const validationSchema = useMemo(
    () =>
      toFormikValidationSchema(
        createCheckoutSchema({
          required: t("ContactForm.errors.required"),
          phoneFormat: t("ContactForm.errors.phoneFormat"),
          tooLong: t("ContactForm.errors.tooLong")
        })
      ),
    [t]
  );

  const formik = useFormik({
    initialValues: initialCheckoutValues,
    onSubmit: handleSubmit,
    validationSchema
  });

  useEffect(() => {
    setHasPendingOrder(readPendingOrderKey() !== null);
    checkoutEntry.current ??= takeCheckoutEntry();
    void refetchProductsInTheCart({ locale: language });
    const disconnect = promo.connect();
    const stop = when(
      () => !cart.refreshing && !promo.blocked,
      () => {
        if (checkoutEntry.current)
          trackCheckoutEntry(cart, checkoutEntry.current);
        checkoutEntry.current = null;
      }
    );
    return () => {
      stop();
      disconnect();
    };
  }, [cart, language, promo, refetchProductsInTheCart]);

  return (
    <section className="flex flex-col gap-6 w-full">
      <Typography tag="h1" text={t("CheckOut.contact")} />
      {paused && (
        <p
          role="status"
          className="rounded-2xl border border-accent-content px-4 py-3 text-sm text-accent-content"
        >
          {t("CheckOut.ordersPaused")}
        </p>
      )}
      <form
        onSubmit={formik.handleSubmit}
        className="flex gap-6 items-start flex-col lg:flex-row"
      >
        <ContactForm formik={formik} />
        <OrderAmount
          showItems
          handleCheckout={formik.submitForm}
          title={t("CheckOut.your-order")}
          textButton={t("Button.Order.text")}
          pendingText={t("Button.Order.pending")}
          isSubmitting={formik.isSubmitting}
          hasPendingOrder={hasPendingOrder}
        >
          {limitedUntil && <OrderLimitNotice time={limitedUntil} />}
        </OrderAmount>
      </form>
    </section>
  );
});

export { CheckoutPage };
