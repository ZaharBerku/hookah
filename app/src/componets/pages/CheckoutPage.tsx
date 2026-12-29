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
import { createIdempotencyKey } from "@/utils/helpers/createIdempotencyKey";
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
  notices: typeof import("../../../messages/uk.json").CheckoutReview;
  ordersPaused?: boolean;
  portal?: boolean;
  orderMessages?: AbstractIntlMessages;
  account?: Account;
}

function CheckoutPage({ account, ...props }: CheckoutPageProps) {
  return account ? (
    <CheckoutWithAccount {...props} account={account} />
  ) : (
    <Checkout {...props} />
  );
}

function CheckoutWithAccount(props: CheckoutPageProps & { account: Account }) {
  const customer = useCustomer(props.account.authenticated);
  const session = useCheckoutSession(customer.status === "ready");
  return <Checkout {...props} customer={customer} session={session} />;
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
  notices,
  ordersPaused = false,
  portal = false,
  orderMessages,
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
  const [review, setReview] = useState<"session" | "access" | "unused" | null>(
    null
  );
  const [guestReview, setGuestReview] = useState<number | null>(null);
  const asGuest =
    !buyer && guestReview !== null && guestReview === (session?.key ?? 0);

  const startNew = () => {
    if (isSubmitting.current) return;
    if (readPendingOrderKey() === idempotencyKey.current)
      clearPendingOrderKey();
    idempotencyKey.current = null;
    setHasPendingOrder(false);
    setReview(null);
    setGuestReview(buyer ? null : session?.key ?? 0);
    void refetchProductsInTheCart();
  };

  const handleSubmit = async (values: CheckoutFormValues, save: boolean) => {
    if (isSubmitting.current || (session && !session.current())) return;
    isSubmitting.current = true;
    setSending(true);
    try {
      const pending = idempotencyKey.current ?? readPendingOrderKey();
      const protect = Boolean(
        portal ||
          buyer ||
          (account?.authenticated && customer?.status !== "signedOut")
      );
      const versioned = pending === null ? protect : pending.startsWith("v2.");
      if (
        !pending &&
        !buyer &&
        !asGuest &&
        (review === "session" ||
          (customer?.status === "signedOut" && customer.expired))
      ) {
        setReview("session");
        return;
      }
      if (review === "unused") setReview(null);
      const expectedTotal = cart.amountWithDiscount;
      const checkout = {
        ...toOrderContact(values),
        locale: getLocale({ locale: locale as "uk" | "ru" }),
        promocode: promocode?.name ?? getCookie(cookiesKeys.promocode),
        items: Object.values(cart.selectedProducts).map((product: any) => ({
          compositeId: product.attributes.compositeId,
          quantity: product.quantity
        })),
        ...(versioned && { version: 2, expectedTotal, contactMode: "call" })
      };
      const headers = {
        "Content-Type": "application/json",
        ...(versioned && { "x-customer-action": "1" }),
        ...(!versioned && protect && { "x-order-recovery": "1" })
      };
      const open = async (renew: boolean) => {
        const response = await fetch("/api/orders/session", {
          method: "POST",
          headers,
          cache: "no-store",
          body: JSON.stringify(
            renew
              ? {}
              : { checkout, sessionVersion: buyer?.sessionVersion, asGuest }
          )
        });
        const data = await response.json();
        if (session && !session.current()) return null;
        if (
          response.ok &&
          (renew || /^v2\.[A-Za-z0-9_-]{43}$/.test(data.idempotencyKey))
        )
          return renew ? pending : (data.idempotencyKey as string);
        if (data.error === "ORDER_ACCESS") {
          idempotencyKey.current = pending;
          setReview(pending ? "access" : "session");
        } else if (data.error === "SESSION_CHANGED") {
          setReview("session");
          customer?.retry();
        } else if (data.error === "ORDERS_PAUSED") {
          setPaused(true);
          notify(t("CheckOut.ordersPaused"));
        } else if (data.error === "INVALID_ORDER") {
          notify(
            t(
              data.fields?.includes("items")
                ? "CheckOut.invalidCart"
                : "CheckOut.invalidContact"
            )
          );
        } else if (data.error === "RATE_LIMITED") {
          notify(t("CheckOut.rateLimited"));
        } else {
          notify(
            renew ? t("CheckOut.maybeAccepted") : notices.portalUnavailable
          );
        }
        return null;
      };
      if (
        versioned &&
        pending &&
        (!idempotencyKey.current || review) &&
        !(await open(true))
      )
        return;
      const key = await prepareOrderAttempt({
        current: pending,
        createKey: versioned ? () => open(false) : undefined,
        checkStock: async () => {
          if (!cart.refreshedWithin(FRESH_STOCK_MS)) {
            await cart.refetchProductsInTheCart();
          }
          if (session && !session.current()) return false;
          if (cart.hasUnavailableItems) {
            notifyUnavailable(cart.unavailableItems.map(({ name }) => name));
            return false;
          }
          if (versioned && cart.amountWithDiscount !== expectedTotal) {
            notify(
              t("CheckOut.totalChanged", { total: cart.amountWithDiscount })
            );
            return false;
          }
          return true;
        }
      });
      if (key === null || (session && !session.current())) return;
      idempotencyKey.current = key;
      const response = await fetch("/api/sendOrder", {
        method: "POST",
        headers,
        body: JSON.stringify({ ...checkout, idempotencyKey: key })
      });
      const result = (await response.json().catch(() => null)) ?? {};
      setPaused(result.error === "ORDERS_PAUSED");
      const retryTime =
        result.error === "ORDER_LIMIT"
          ? formatRetryTime(result.retryAfterSeconds, locale)
          : null;
      setLimitedUntil(retryTime);
      if (versioned && (response.ok ? result.ok !== true : !result.error)) {
        notify(t("CheckOut.maybeAccepted"));
        return;
      }
      const unused =
        versioned &&
        response.status === 409 &&
        result.error === "ATTEMPT_UNUSED";
      const finished = versioned
        ? response.ok ||
          unused ||
          (response.status === 409 &&
            ["TOTAL_CHANGED", "OUT_OF_STOCK"].includes(result.error)) ||
          (response.status === 422 && result.error === "PROMOCODE_INVALID")
        : !shouldKeepIdempotencyKey(response.status, result.error);
      if (finished) {
        idempotencyKey.current = null;
        if (readPendingOrderKey() === key) clearPendingOrderKey();
      }
      if (response.ok) {
        setReview(null);
        if (!result.replayed)
          trackPurchase(
            versioned
              ? { ...result.receipt, transaction_id: createIdempotencyKey() }
              : result.receipt,
            cart
          );
        deleteCookie(cookiesKeys.promocode);
        cart.clearCart();
        const orderRef =
          versioned && (!session || session.current()) ? result.ref : undefined;
        const messages = account?.messages ?? orderMessages;
        if (
          account &&
          !result.replayed &&
          (versioned || !protect) &&
          session?.current() &&
          (buyer || customer?.status === "signedOut")
        ) {
          const details = orderDefaults(values, buyer, save);
          modal.openModal(modalNames.ModalCompletionOrder, {
            messages: account.messages,
            orderRef,
            details,
            result:
              details.save && buyer
                ? saveOrderDefaults(details, buyer)
                : undefined
          });
        } else if (orderRef && messages) {
          modal.openModal(modalNames.ModalCompletionOrder, {
            messages,
            orderRef
          });
        } else modal.openModal(modalNames.ModalCompletionOrder);
        return;
      }
      if (session && !session.current()) return;
      if (unused) {
        setReview("unused");
        await refetchProductsInTheCart();
      } else if (
        result.error === "ORDER_ACCESS" ||
        result.error === "ATTEMPT_CHANGED" ||
        (versioned && response.status === 400)
      ) {
        setReview("access");
      } else if (result.error === "SESSION_CHANGED") {
        setReview("session");
        customer?.retry();
      } else if (result.error === "COOKIES_REQUIRED") {
        setReview("access");
        notify(notices.cookiesRequired);
      } else if (result.error === "TOTAL_CHANGED") {
        notify(t("CheckOut.totalChanged", { total: result.expectedTotal }));
        await refetchProductsInTheCart();
      } else if (result.error === "ORDERS_PAUSED") {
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
      setHasPendingOrder(
        (idempotencyKey.current ?? readPendingOrderKey()) !== null
      );
    }
  };

  useEffect(() => {
    const entry = checkoutEntry.current === null ? takeCheckoutEntry() : null;
    if (entry) checkoutEntry.current = entry;
    refetchProductsInTheCart().then(() => {
      if (entry) trackCheckoutEntry(cart, entry);
    });
  }, [cart, refetchProductsInTheCart]);

  return {
    handleSubmit,
    hasPendingOrder,
    paused,
    limitedUntil,
    sending,
    review,
    startNew
  };
}

function focusReview(element: HTMLDivElement | null) {
  if (!element) return;
  element.focus({ preventScroll: true });
  element.scrollIntoView({ block: "center" });
}

function CheckoutForm({
  notices,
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
          {order.review && (
            <div
              key={order.review}
              ref={focusReview}
              role="alert"
              tabIndex={-1}
              className="rounded-lg text-sm focus-visible:outline-offset-4"
            >
              <p>
                {order.review === "unused"
                  ? notices.reviewUnused
                  : order.review === "session"
                    ? notices.reviewSession
                    : notices.reviewAccess}
              </p>
              {order.review !== "unused" && (
                <button
                  type="button"
                  className="min-h-11 font-medium underline underline-offset-4 disabled:opacity-60"
                  disabled={sending || customer?.status === "loading"}
                  onClick={order.startNew}
                >
                  {buyer ? notices.startNew : notices.continueGuest}
                </button>
              )}
            </div>
          )}
        </OrderAmount>
      </form>
    </section>
  );
}

export { CheckoutPage };
