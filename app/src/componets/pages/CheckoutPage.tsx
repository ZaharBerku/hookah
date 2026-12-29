"use client";

import { Typography } from "@/componets/atoms";
import { OrderLimitNotice } from "@/componets/molecules/OrderLimitNotice";
import { ContactForm, OrderAmountSkeleton } from "@/componets/organisms";
import { useFormik } from "formik";
import { runInAction, when } from "mobx";
import { observer } from "mobx-react-lite";
import { useLocale, useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "react-hot-toast";
import { toFormikValidationSchema } from "zod-formik-adapter";

import { useStores } from "@/hooks";
import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";
import {
  readReceipt,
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
import { formatKop } from "@/lib/formatKop";
import { isOrderId } from "@/lib/orderDiagnostics";
import { formatRetryTime } from "@/lib/retryTime";
import type { CheckoutEntry } from "@/lib/storefrontAnalytics";
import { submitOrder } from "@/lib/submitOrder";
import {
  clearPendingOrderKey,
  getLocale,
  prepareOrderAttempt
} from "@/utils/helpers";
import {
  type OrderIdentity,
  type PendingOrder,
  readPendingOrder,
  unresolvedOrder
} from "@/utils/helpers/pendingOrder";
import { modalNames } from "@/utils/variables";

const ALREADY_ACCEPTED_TOAST_MS = 10_000;
const UNCERTAIN_TOAST = "checkout-uncertain";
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
    if (cart.refreshFailed) toast.error(messages.cart);
    else if (promo.error === "UNAVAILABLE") toast.error(messages.promocode);
    else if (promo.blocked && !promo.name && !promo.error)
      toast(messages.applyOrRemove);
    else toast.error(messages.checkTotal);
  };
  const notifyUncertain = () =>
    toast.error(t("CheckOut.maybeAccepted"), { id: UNCERTAIN_TOAST });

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
      const saved = attempt.current ?? readPendingOrder();
      const pending = unresolvedOrder(saved);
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
        current: saved,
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
      const input = promo.input;
      if (!replayOnly) promo.acknowledge();
      const { response, result, keepKey } = await submitOrder({
        key,
        order,
        contact: toOrderContact(values),
        locale: language,
        pending,
        replayOnly,
        remember: (next) => {
          attempt.current = next;
        }
      });
      setPaused(result.error === "ORDERS_PAUSED");
      const retryTime =
        result.error === "ORDER_LIMIT"
          ? formatRetryTime(result.retryAfterSeconds, locale)
          : null;
      setLimitedUntil(retryTime);
      if (!keepKey) toast.dismiss?.(UNCERTAIN_TOAST);
      if (response.ok) {
        trackPurchase(result.receipt, cart);
        const basketChanged =
          cart.orderItems.length !== order.items.length ||
          order.items.some(
            ({ compositeId, quantity }) =>
              cart.selectedProducts[compositeId]?.quantity !== quantity
          );
        const keepPromo = promo.syncCookie() || promo.input !== input;
        const name = modalNames.ModalCompletionOrder;
        if (pending || basketChanged || keepPromo) {
          const receipt = readReceipt(result.receipt);
          const total = receipt && Math.round(receipt.value * 100);
          const confirmation =
            receipt &&
            isOrderId(receipt.transaction_id) &&
            total !== null &&
            Number.isSafeInteger(total) &&
            total / 100 === receipt.value
              ? t("CheckOut.earlierOrder", {
                  orderId: receipt.transaction_id,
                  total: formatKop(total)
                })
              : messages.previousOrderAccepted;
          runInAction(() => {
            modal.data = {
              ...modal.data,
              [name]: { confirmation, basketChanged }
            };
          });
        }
        if (!basketChanged) cart.clearCart({ keepPromo });
        modal.openModal(name);
        return;
      }
      if (result.error === "ORDERS_PAUSED") {
        toast.error(t("CheckOut.ordersPaused"), {
          duration: ALREADY_ACCEPTED_TOAST_MS
        });
      } else if (result.error === "OUT_OF_STOCK" && !keepKey) {
        const names = (result.items || []).map((item: any) => {
          const name =
            item.name ||
            cart.selectedProducts[item.compositeId]?.attributes.name;
          if (item.missing) cart.removeProductFromCart(item.compositeId);
          return name;
        });
        notifyUnavailable(names.filter(Boolean));
        await refetchProductsInTheCart();
      } else if (result.error === "PROMOCODE_CHANGED" && !keepKey) {
        const refresh = refetchProductsInTheCart();
        if (promo.name === order.promocode) promo.refreshChanged();
        await refresh;
      } else if (result.error === "PROMOCODE_INVALID" && !keepKey) {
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
        if (keepKey) notifyUncertain();
        else toast.error(t("CheckOut.previousFailed"));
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
      } else if (pending || response.status >= 500) notifyUncertain();
      else toast.error(t("CheckOut.error"));
    } catch {
      if (unresolvedOrder(attempt.current)) notifyUncertain();
      else toast.error(t("CheckOut.error"));
    } finally {
      isSubmitting.current = false;
      setHasPendingOrder(unresolvedOrder(attempt.current) !== null);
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
    setHasPendingOrder(unresolvedOrder() !== null);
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
