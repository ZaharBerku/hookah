"use client";

import { Typography } from "@/componets/atoms";
import { OrderLimitNotice } from "@/componets/molecules/OrderLimitNotice";
import { ContactForm, OrderAmountSkeleton } from "@/componets/organisms";
import {
  AccountCheckout,
  SaveDefault
} from "@/componets/organisms/AccountCheckout";
import { deleteCookie, getCookie } from "cookies-next";
import { useFormik } from "formik";
import { observer } from "mobx-react-lite";
import {
  type AbstractIntlMessages,
  NextIntlClientProvider,
  useLocale,
  useTranslations
} from "next-intl";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "react-hot-toast";
import { toFormikValidationSchema } from "zod-formik-adapter";

import { useStores } from "@/hooks";
import {
  useCheckoutDefaults,
  useCheckoutSession
} from "@/hooks/useCheckoutDefaults";
import { type UseCustomer, useCustomer } from "@/hooks/useCustomer";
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
import {
  orderDefaults,
  saveOrderDefaults,
  toDefaultDelivery
} from "@/lib/customerDelivery";
import { formatRetryTime } from "@/lib/retryTime";
import type { CheckoutEntry } from "@/lib/storefrontAnalytics";
import {
  clearPendingOrderKey,
  getLocale,
  prepareOrderAttempt,
  readPendingOrderKey,
  shouldKeepIdempotencyKey
} from "@/utils/helpers";
import { modalNames, cookiesKeys } from "@/utils/variables";

const ALREADY_ACCEPTED_TOAST_MS = 10_000;
// The server checks stock again when it places the order.
const FRESH_STOCK_MS = 5 * 60_000;

const OrderAmount = dynamic(() => import("../organisms/OrderAmount"), {
  ssr: false,
  loading: () => <OrderAmountSkeleton />
});

// Messages live outside the page and stay after it, so each one is kept out of recordings itself.
const notify = (message: string, options?: { duration: number }) =>
  toast.error(message, { ...options, className: "ph-no-capture" });

type Account = { authenticated: boolean; messages: AbstractIntlMessages };
interface CheckoutPageProps {
  ordersPaused?: boolean;
  account?: Account;
}

function CheckoutPage({ ordersPaused, account }: CheckoutPageProps) {
  return account ? (
    <CheckoutWithAccount account={account} ordersPaused={ordersPaused} />
  ) : (
    <Checkout ordersPaused={ordersPaused} />
  );
}

function CheckoutWithAccount({
  account,
  ordersPaused
}: {
  account: Account;
  ordersPaused?: boolean;
}) {
  const customer = useCustomer(account.authenticated);
  const session = useCheckoutSession(customer.status === "ready");
  return (
    <Checkout
      ordersPaused={ordersPaused}
      account={account}
      customer={customer}
      session={session}
    />
  );
}

type CheckoutProps = CheckoutPageProps & {
  customer?: UseCustomer;
  session?: ReturnType<typeof useCheckoutSession>;
};
const Checkout = observer((props: CheckoutProps) => {
  const order = useOrder(props);
  return <CheckoutForm key={props.session?.key} {...props} order={order} />;
});

function useOrder({
  ordersPaused = false,
  account,
  customer,
  session
}: CheckoutProps) {
  const t = useTranslations();
  const locale = useLocale();
  const { cart, modal } = useStores();
  const { promocode } = cart;
  const { refetchProductsInTheCart } = cart;
  const notifyUnavailable = (names: string[]) => {
    notify(t("CheckOut.unavailable", { names: names.join(", ") }));
  };

  const idempotencyKey = useRef<string | null>(null);
  const isSubmitting = useRef(false);
  const checkoutEntry = useRef<CheckoutEntry | null>(null);
  const [hasPendingOrder, setHasPendingOrder] = useState(
    () => readPendingOrderKey() !== null
  );
  const [paused, setPaused] = useState(ordersPaused);
  const [limitedUntil, setLimitedUntil] = useState<string | null>(null);

  const [sending, setSending] = useState(false);
  const buyer = customer?.status === "ready" ? customer : null;

  const handleSubmit = async (values: CheckoutFormValues, save: boolean) => {
    if (isSubmitting.current || (session && !session.current())) return;
    isSubmitting.current = true;
    setSending(true);
    try {
      const key = await prepareOrderAttempt({
        current: idempotencyKey.current,
        checkStock: async () => {
          if (!cart.refreshedWithin(FRESH_STOCK_MS)) {
            await refetchProductsInTheCart();
          }
          if (session && !session.current()) return false;
          if (!cart.hasUnavailableItems) return true;
          notifyUnavailable(cart.unavailableItems.map(({ name }) => name));
          return false;
        }
      });
      if (key === null || (session && !session.current())) return;
      idempotencyKey.current = key;
      const response = await fetch("/api/sendOrder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...toOrderContact(values),
          idempotencyKey: key,
          locale: getLocale({ locale: locale as "uk" | "ru" }),
          promocode: promocode?.name ?? getCookie(cookiesKeys.promocode),
          items: Object.values(cart.selectedProducts).map((product: any) => ({
            compositeId: product.attributes.compositeId,
            quantity: product.quantity
          }))
        })
      });
      const result = (await response.json().catch(() => null)) ?? {};
      setPaused(result.error === "ORDERS_PAUSED");
      const retryTime =
        result.error === "ORDER_LIMIT"
          ? formatRetryTime(result.retryAfterSeconds, locale)
          : null;
      setLimitedUntil(retryTime);
      if (!shouldKeepIdempotencyKey(response.status, result.error)) {
        idempotencyKey.current = null;
        if (readPendingOrderKey() === key) clearPendingOrderKey();
      }
      if (response.ok) {
        trackPurchase(result.receipt, cart);
        deleteCookie(cookiesKeys.promocode);
        cart.clearCart();
        if (
          account &&
          session?.current() &&
          (buyer || customer?.status === "signedOut")
        ) {
          const details = orderDefaults(values, buyer, save);
          modal.openModal(modalNames.ModalCompletionOrder, {
            messages: account.messages,
            details,
            result:
              details.save && buyer
                ? saveOrderDefaults(details, buyer)
                : undefined
          });
        } else modal.openModal(modalNames.ModalCompletionOrder);
        return;
      }
      if (session && !session.current()) return;
      if (result.error === "ORDERS_PAUSED") {
        notify(t("CheckOut.ordersPaused"), {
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
      } else if (result.error === "PROMOCODE_INVALID") {
        cart.setPromocode(null);
        deleteCookie(cookiesKeys.promocode);
        notify(t("CheckOut.promocodeInvalid"));
      } else if (result.error === "INVALID_ORDER") {
        notify(
          t(
            result.fields?.includes("items")
              ? "CheckOut.invalidCart"
              : "CheckOut.invalidContact"
          )
        );
      } else if (retryTime) {
        notify(t("CheckOut.orderLimit", { time: retryTime }), {
          duration: ALREADY_ACCEPTED_TOAST_MS
        });
      } else if (result.error === "RATE_LIMITED") {
        notify(t("CheckOut.rateLimited"));
      } else if (result.error === "ORDER_CANCELLED") {
        notify(t("CheckOut.previousCancelled"));
      } else if (result.error === "ORDER_COMPLETED") {
        notify(t("CheckOut.previousCompleted", { orderId: result.orderId }));
      } else if (result.error === "ORDER_ALREADY_ACCEPTED") {
        notify(t("CheckOut.previousAccepted", { orderId: result.orderId }), {
          duration: ALREADY_ACCEPTED_TOAST_MS
        });
      } else if (result.error === "ORDER_FAILED") {
        notify(t("CheckOut.previousFailed"));
      } else if (result.error === "IDEMPOTENCY_CONFLICT") {
        notify(t("CheckOut.alreadyAccepted", { orderId: result.orderId }), {
          duration: ALREADY_ACCEPTED_TOAST_MS
        });
      } else if (
        result.error === "ORDER_IN_PROGRESS" ||
        result.error === "STOCK_BUSY"
      ) {
        notify(t("CheckOut.retryShortly"));
      } else {
        notify(
          t(
            response.status >= 500 ? "CheckOut.maybeAccepted" : "CheckOut.error"
          )
        );
      }
    } catch {
      if (session && !session.current()) return;
      notify(
        t(idempotencyKey.current ? "CheckOut.maybeAccepted" : "CheckOut.error")
      );
    } finally {
      isSubmitting.current = false;
      setSending(false);
      setHasPendingOrder(idempotencyKey.current !== null);
    }
  };

  useEffect(() => {
    const entry = checkoutEntry.current === null ? takeCheckoutEntry() : null;
    if (entry) checkoutEntry.current = entry;
    refetchProductsInTheCart().then(() => {
      if (entry) trackCheckoutEntry(cart, entry);
    });
  }, [cart, refetchProductsInTheCart]);

  return { handleSubmit, hasPendingOrder, paused, limitedUntil, sending };
}

function CheckoutForm({
  account,
  customer,
  session,
  order
}: CheckoutProps & { order: ReturnType<typeof useOrder> }) {
  const { handleSubmit, hasPendingOrder, paused, limitedUntil, sending } =
    order;
  const t = useTranslations();
  const locale = useLocale();
  const [save, setSave] = useState(false);
  const buyer = customer?.status === "ready" ? customer : null;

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
    onSubmit: (values) => handleSubmit(values, save),
    validationSchema
  });

  const defaults = useCheckoutDefaults(
    buyer?.profile ?? null,
    locale,
    formik.setFormikState
  );

  return (
    <section className="ph-no-capture flex flex-col gap-6 w-full">
      <Typography tag="h1" text={t("CheckOut.contact")} />
      {account && session && customer && (
        <NextIntlClientProvider
          locale={locale}
          timeZone="Europe/Kyiv"
          messages={account.messages}
        >
          <AccountCheckout
            customer={customer}
            defaults={defaults}
            signingIn={session.signingIn}
            onReplace={() => {
              setSave(false);
              defaults.replace();
            }}
          />
        </NextIntlClientProvider>
      )}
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
        <div className="flex min-w-0 w-full flex-[60%] flex-col gap-4">
          <ContactForm
            key={defaults.generation}
            formik={formik}
            privateLookup={Boolean(account)}
            onEdit={(field) => {
              defaults.edit(field);
              setSave(false);
            }}
          />
          {buyer && account && (
            <NextIntlClientProvider
              locale={locale}
              timeZone="Europe/Kyiv"
              messages={account.messages}
            >
              <SaveDefault
                checked={save}
                available={Boolean(toDefaultDelivery(formik.values))}
                onChange={setSave}
              />
            </NextIntlClientProvider>
          )}
        </div>
        <OrderAmount
          handleCheckout={formik.submitForm}
          title={t("CheckOut.your-order")}
          textButton={t("Button.Order.text")}
          pendingText={t("Button.Order.pending")}
          isSubmitting={sending || formik.isSubmitting}
          hasPendingOrder={hasPendingOrder}
        >
          {limitedUntil && <OrderLimitNotice time={limitedUntil} />}
        </OrderAmount>
      </form>
    </section>
  );
}

export { CheckoutPage };
