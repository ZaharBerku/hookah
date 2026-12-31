"use client";

import { Typography } from "@/componets/atoms";
import { OrderLimitNotice } from "@/componets/molecules/OrderLimitNotice";
import { ContactForm, OrderAmountSkeleton } from "@/componets/organisms";
import {
  AccountCheckout,
  SaveDefault
} from "@/componets/organisms/AccountCheckout";
import { useFormik } from "formik";
import { when } from "mobx";
import { observer } from "mobx-react-lite";
import {
  type AbstractIntlMessages,
  NextIntlClientProvider,
  useLocale,
  useTranslations
} from "next-intl";
import dynamic from "next/dynamic";
import {
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { toast } from "react-hot-toast";
import { toFormikValidationSchema } from "zod-formik-adapter";

import { useStores } from "@/hooks";
import {
  useCheckoutDefaults,
  useCheckoutSession
} from "@/hooks/useCheckoutDefaults";
import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";
import { type UseCustomer, useCustomer } from "@/hooks/useCustomer";
import { useTabVisibility } from "@/hooks/useTabVisibility";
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
import {
  defaultsStored,
  orderDefaults,
  saveOrderDefaults
} from "@/lib/customerDelivery";
import type { PricingConsent } from "@/lib/customerQuote";
import { formatKop } from "@/lib/formatKop";
import { isOrderId } from "@/lib/orderDiagnostics";
import { claimCheckoutPurchase } from "@/lib/purchaseClaim";
import { formatRetryTime } from "@/lib/retryTime";
import type { CheckoutEntry } from "@/lib/storefrontAnalytics";
import { submitOrder } from "@/lib/submitOrder";
import { withReadDeadline } from "@/lib/withTimeout";
import {
  clearPendingOrderKey,
  getLocale,
  prepareOrderAttempt,
  readPendingOrderKey
} from "@/utils/helpers";
import { createIdempotencyKey } from "@/utils/helpers/createIdempotencyKey";
import {
  type OrderIdentity,
  type PendingOrder,
  readPendingOrder,
  unresolvedOrder
} from "@/utils/helpers/pendingOrder";
import { modalNames } from "@/utils/variables";

const ALREADY_ACCEPTED_TOAST_MS = 10_000;
const UNCERTAIN_TOAST = "checkout-uncertain";
const REPEAT_CLICK_MS = 500;
const REPEAT_CLICK_RADIUS_PX = 44;
// Allow queued input to arrive. Event timestamps decide when a gesture ends.
const RESTART_CLEANUP_MS = 1000;
// The server checks stock again when it places the order.
const FRESH_STOCK_MS = 5 * 60_000;

const OrderAmount = dynamic(() => import("../organisms/OrderAmount"), {
  ssr: false,
  loading: () => <OrderAmountSkeleton />
});

// Messages live outside the page and stay after it, so each one is kept out of recordings itself.
const notify = (
  message: string,
  options?: { duration?: number; id?: string }
) => toast.error(message, { ...options, className: "ph-no-capture" });

type Account = { authenticated: boolean; messages: AbstractIntlMessages };
interface CheckoutPageProps {
  notices: typeof import("../../../messages/uk.json").CheckoutReview;
  ordersPaused?: boolean;
  portal?: boolean;
  reviewGuest?: boolean;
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

function pendingAction(saved: PendingOrder | null, sessionKey?: number) {
  if (!saved) return null;
  return {
    lookup: Boolean(saved.consent || saved.replayOnly || !saved.identity),
    versioned: saved.key.startsWith("v2."),
    sessionKey
  };
}

function useOrder({
  notices,
  ordersPaused = false,
  portal = false,
  reviewGuest = false,
  orderMessages,
  account,
  customer,
  session
}: CheckoutProps) {
  const t = useTranslations();
  const messagesForRead = useCheckoutReadMessages();
  const locale = useLocale();
  const { cart, modal } = useStores();
  const { promo } = cart;
  const language = getLocale({ locale: locale as "uk" | "ru" });
  const { refetchProductsInTheCart } = cart;
  const notifyUnavailable = (names: string[]) => {
    notify(t("CheckOut.unavailable", { names: names.join(", ") }));
  };
  const notifyUnconfirmed = () => {
    if (cart.refreshFailed) notify(messagesForRead.cart);
    else if (promo.error === "UNAVAILABLE") notify(messagesForRead.promocode);
    else if (cart.personal?.error === "UNAVAILABLE")
      notify(messagesForRead.pricingError);
    else if (promo.blocked && !promo.name && !promo.error)
      toast(messagesForRead.applyOrRemove, { className: "ph-no-capture" });
    else notify(messagesForRead.checkTotal);
  };
  const notifyUncertain = () =>
    notify(t("CheckOut.maybeAccepted"), { id: UNCERTAIN_TOAST });
  const notifyInvalid = (fields?: string[]) =>
    notify(
      fields?.includes("items")
        ? t("CheckOut.invalidCart")
        : notices.invalidContact
    );

  const attempt = useRef<PendingOrder | null>(null);
  const isSubmitting = useRef(false);
  const checkoutEntry = useRef<CheckoutEntry | null>(null);
  const [pendingState, setPendingState] = useState(() =>
    pendingAction(unresolvedOrder(), session?.key)
  );
  const [paused, setPaused] = useState(ordersPaused);
  const [limitedUntil, setLimitedUntil] = useState<string | null>(null);

  const [sending, setSending] = useState(false);
  const buyer = customer?.status === "ready" ? customer : null;
  const [review, setReview] = useState<"session" | "access" | "unused" | null>(
    null
  );
  const [guestReview, setGuestReview] = useState<number | null>(null);
  const accountUnavailable = reviewGuest || customer?.status === "error";
  const asGuest = !buyer && guestReview === (session?.key ?? 0);
  if (guestReview !== null && !asGuest) setGuestReview(null);

  const pricingVersion =
    buyer?.profile.benefit && portal ? buyer.sessionVersion : undefined;
  const lookupOnly = Boolean(
    pendingState &&
      (pendingState.lookup ||
        cart.hasUnavailableItems ||
        promo.blocked ||
        pricingVersion ||
        (pendingState.versioned
          ? pendingState.sessionKey !== session?.key
          : portal || buyer))
  );

  useEffect(() => {
    if (attempt.current?.key.startsWith("v2."))
      attempt.current = { key: attempt.current.key };
  }, [session?.key]);

  const startNew = () => {
    if (isSubmitting.current) return;
    if (readPendingOrderKey() === attempt.current?.key) clearPendingOrderKey();
    attempt.current = null;
    setPendingState(null);
    setReview(null);
    setGuestReview(buyer ? null : session?.key ?? 0);
    void refetchProductsInTheCart();
  };

  const handleSubmit = async (
    values: CheckoutFormValues,
    save: boolean,
    { noCall, paymentMethod }: ReturnType<typeof usePackingPreferences>
  ) => {
    if (isSubmitting.current || (session && !session.current())) return;
    let saved = attempt.current ?? readPendingOrder();
    const pending = unresolvedOrder(saved);
    const checkingBranch = values.mapCheck?.status === "checking";
    if (!pending && checkingBranch) {
      notify(t("ContactForm.branchMap.confirmAfterCheck"), {
        id: "checkout-branch-check"
      });
      return;
    }
    isSubmitting.current = true;
    setSending(true);
    try {
      if (!pending && !cart.orderItems.length) return;
      const protect = Boolean(
        portal ||
          buyer ||
          (account?.authenticated && customer?.status !== "signedOut")
      );
      const versioned = pending ? pending.key.startsWith("v2.") : protect;
      if (versioned && saved?.refused) {
        if (readPendingOrderKey() === saved.key) clearPendingOrderKey();
        attempt.current = saved = null;
      }
      if (
        !pending &&
        !buyer &&
        !asGuest &&
        (accountUnavailable ||
          review === "session" ||
          (customer?.status === "signedOut" && customer.expired))
      ) {
        setReview("session");
        return;
      }
      if (review === "unused") setReview(null);
      const currentPrice = () =>
        pricingVersion
          ? cart.personal.current(pricingVersion, values.deliveryType)
          : null;
      let quote = currentPrice();
      const consent = (): PricingConsent | undefined =>
        pending
          ? pending.consent
          : quote
            ? {
                pricingVersion: 1,
                quoteId: quote.quoteId,
                expectedGoodsKop: quote.goodsKop,
                expectedTotalKop: quote.totalKop,
                packingState: quote.packingState
              }
            : undefined;
      const identity = (): OrderIdentity => ({
        items: cart.orderItems,
        promocode: promo.name || undefined,
        promoQuoteId: consent() ? undefined : promo.cost?.quoteId
      });
      const confirmed = pending?.identity ?? identity();
      const context = cart.pricingContext;
      const terms = promo.confirmation;
      const selection = cart.selectedProducts;
      let refreshId = cart.refreshId;
      const matches = () =>
        (!pricingVersion || Boolean(quote && currentPrice() === quote)) &&
        customer?.status !== "loading" &&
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
      const expectedTotal = cart.amountWithDiscount;
      const protection = () =>
        versioned
          ? ({
              version: 2,
              contactMode: "call",
              ...(!pending &&
                (quote?.packingState === "estimated" ||
                  quote?.packingState === "unknown") && {
                  contactMode: noCall ? ("noCall" as const) : ("call" as const),
                  paymentMethod
                }),
              ...(consent() ?? { expectedTotal })
            } as const)
          : undefined;
      const contact = toOrderContact(values);
      const checkout = () => ({
        ...contact,
        locale: language,
        ...confirmed,
        ...protection()
      });
      const open = async (renew: boolean) => {
        const { response, data } = await withReadDeadline(
          async (signal) => {
            const response = await fetch("/api/orders/session", {
              signal,
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-customer-action": "1"
              },
              cache: "no-store",
              body: JSON.stringify(
                renew
                  ? {}
                  : {
                      checkout: checkout(),
                      sessionVersion: buyer?.sessionVersion,
                      asGuest
                    }
              )
            });
            return { response, data: await response.json() };
          },
          25_000,
          "Order preparation timed out"
        );
        if (session && !session.current()) return null;
        if (
          response.ok &&
          (renew || /^v2\.[A-Za-z0-9_-]{43}$/.test(data.idempotencyKey))
        )
          return renew ? pending?.key ?? null : (data.idempotencyKey as string);
        if (data.error === "ORDER_ACCESS") {
          attempt.current = pending;
          setReview(pending ? "access" : "session");
        } else if (data.error === "SESSION_CHANGED") {
          setReview("session");
          customer?.retry();
        } else if (data.error === "ORDERS_PAUSED") {
          setPaused(true);
          notify(t("CheckOut.ordersPaused"));
        } else if (data.error === "INVALID_ORDER") {
          notifyInvalid(data.fields);
        } else if (data.error === "RATE_LIMITED") {
          notify(notices.rateLimited);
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
        (!attempt.current || review) &&
        !(await open(true))
      )
        return;
      const refuseRefresh = () => {
        if (session && !session.current()) return false;
        if (pricingVersion) cart.personal.review(false);
        notifyUnconfirmed();
        return false;
      };
      const key = await prepareOrderAttempt({
        current: saved,
        createKey: versioned ? () => open(false) : undefined,
        checkStock: async () => {
          if (!cart.refreshedWithin(FRESH_STOCK_MS)) {
            const refresh = cart.refetchProductsInTheCart({ locale: language });
            refreshId = cart.refreshId;
            if (
              (await refresh) === false ||
              refreshId !== cart.refreshId ||
              !(await promo.waitForCheck())
            ) {
              return refuseRefresh();
            }
            if (
              quote &&
              currentPrice() !== quote &&
              !cart.hasUnavailableItems
            ) {
              const refreshed = await cart.personal.confirmRefresh(quote);
              if (!refreshed) return refuseRefresh();
              quote = refreshed;
            }
          }
          if (session && !session.current()) return false;
          if (cart.hasUnavailableItems) {
            notifyUnavailable(cart.unavailableItems.map(({ name }) => name));
            return false;
          }
          if (
            versioned &&
            !consent() &&
            cart.amountWithDiscount !== expectedTotal
          ) {
            notify(
              t("CheckOut.totalChanged", {
                total: formatKop(Math.round(cart.amountWithDiscount * 100))
              })
            );
            return false;
          }
          if (!matches()) return refuseRefresh();
          return true;
        }
      });
      if (key === null || (session && !session.current())) return;
      const recoveryOnly = !versioned && protect;
      const mustLookup =
        recoveryOnly ||
        (versioned && checkingBranch) ||
        !matches() ||
        cart.hasUnavailableItems ||
        Boolean(
          pending &&
            (!pending.identity ||
              pending.replayOnly ||
              pending.consent ||
              pricingVersion)
        );
      if (!pending && mustLookup) {
        if (readPendingOrderKey() === key) clearPendingOrderKey();
        refuseRefresh();
        return;
      }
      const order =
        pending && !pending.identity
          ? {
              items: cart.orderItems,
              promocode: promo.name || promo.input.trim() || undefined
            }
          : confirmed;
      const input = promo.input;
      const mode = mustLookup
        ? "lookup"
        : checkingBranch
          ? "temporaryLookup"
          : "submit";
      if (mode === "submit") promo.acknowledge();
      const purchaseCart = {
        cart: cart.cart,
        selectedProducts: cart.selectedProducts
      };
      const { response, result, keepKey } = await submitOrder({
        key,
        order,
        contact,
        locale: language,
        pending,
        mode,
        recoveryOnly,
        portal: protection(),
        remember: (next) => {
          attempt.current =
            next && session && !session.current() ? { key: next.key } : next;
        }
      });
      const currentSession = !session || session.current();
      if (
        !currentSession &&
        (!response.ok || (versioned && result.ok !== true))
      )
        return;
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
      if (!keepKey) toast.dismiss?.(UNCERTAIN_TOAST);
      if (response.ok) {
        setReview(null);
        const receipt = currentSession ? readReceipt(result.receipt) : null;
        const purchaseId = versioned && result.receipt?.purchaseId;
        if (receipt && purchaseId) {
          const current = () => !session || session.current();
          void claimCheckoutPurchase(
            result.ref,
            purchaseId,
            buyer?.sessionVersion,
            current
          )
            .then((claimed) => {
              if (claimed && current())
                trackPurchase(
                  { ...receipt, transaction_id: purchaseId },
                  purchaseCart
                );
            })
            .catch(() => {});
        } else if (currentSession && !purchaseId && !result.replayed)
          trackPurchase(
            versioned
              ? { ...result.receipt, transaction_id: createIdempotencyKey() }
              : result.receipt,
            purchaseCart
          );
        let basketChanged =
          selection !== cart.selectedProducts ||
          cart.orderItems.length !== order.items.length ||
          order.items.some(
            ({ compositeId, quantity }) =>
              cart.selectedProducts[compositeId]?.quantity !== quantity
          );
        const keepPromo =
          (promo.syncCookie() && Boolean(promo.name)) || promo.input !== input;
        if (!basketChanged)
          basketChanged =
            cart.clearCart({ keepPromo, afterOrder: true }) === false;
        const orderRef = versioned && currentSession ? result.ref : undefined;
        const messages = account?.messages ?? orderMessages;
        const total = receipt && Math.round(receipt.value * 100);
        const showReceipt =
          pending || basketChanged || keepPromo || result.replayed;
        const reservation =
          orderRef &&
          ["estimated", "unknown"].includes(result.receipt?.packingState);
        const confirmation = reservation
          ? messagesForRead.reserved
          : showReceipt &&
              receipt &&
              isOrderId(receipt.transaction_id) &&
              total !== null &&
              Number.isSafeInteger(total) &&
              total / 100 === receipt.value
            ? t("CheckOut.earlierOrder", {
                orderId: receipt.transaction_id,
                total: formatKop(total)
              })
            : showReceipt && !versioned
              ? messagesForRead.previousOrderAccepted
              : undefined;
        const summary =
          confirmation || basketChanged
            ? {
                confirmation,
                basketChanged,
                ...(reservation &&
                  (result.noCall || (!result.replayed && noCall)) && {
                    noCall: true
                  })
              }
            : undefined;
        const details =
          account &&
          !result.replayed &&
          (versioned || !protect) &&
          session?.current() &&
          (buyer || customer?.status === "signedOut")
            ? orderDefaults(values, buyer, save)
            : null;
        if (
          account &&
          details &&
          (!buyer || !defaultsStored(buyer.profile, details.patch))
        ) {
          modal.openModal(modalNames.ModalCompletionOrder, {
            ...summary,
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
            ...summary,
            messages,
            orderRef
          });
        } else modal.openModal(modalNames.ModalCompletionOrder, summary);
        return;
      }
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
        if (selection !== cart.selectedProducts || terms !== promo.confirmation)
          return;
        if (result.quote || consent()) {
          if (pricingVersion) cart.personal.review();
          else customer?.retry();
          toast(messagesForRead.checkTotal, { className: "ph-no-capture" });
        } else {
          notify(
            typeof result.expectedTotal === "number"
              ? t("CheckOut.totalChanged", {
                  total: formatKop(Math.round(result.expectedTotal * 100))
                })
              : messagesForRead.checkTotal
          );
        }
        await refetchProductsInTheCart();
      } else if (result.error === "ORDERS_PAUSED") {
        notify(t("CheckOut.ordersPaused"), {
          duration: ALREADY_ACCEPTED_TOAST_MS
        });
      } else if (result.error === "OUT_OF_STOCK" && !keepKey) {
        const unchanged = selection === cart.selectedProducts;
        const names = (result.items || []).map((item: any) => {
          const name =
            item.name || selection[item.compositeId]?.attributes.name;
          if (item.missing && unchanged)
            cart.removeProductFromCart(item.compositeId);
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
        notify(t("CheckOut.promocodeInvalid"));
      } else if (result.error === "INVALID_ORDER") {
        notifyInvalid(result.fields);
      } else if (retryTime) {
        notify(t("CheckOut.orderLimit", { time: retryTime }), {
          duration: ALREADY_ACCEPTED_TOAST_MS
        });
      } else if (result.error === "RATE_LIMITED") {
        notify(notices.rateLimited);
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
      } else if (result.error === "ORDER_NOT_FOUND") {
        if (keepKey) notifyUncertain();
        else notify(t("CheckOut.previousFailed"));
      } else if (result.error === "IDEMPOTENCY_CONFLICT") {
        notify(t("CheckOut.alreadyAccepted", { orderId: result.orderId }), {
          duration: ALREADY_ACCEPTED_TOAST_MS
        });
      } else if (
        result.error === "ORDER_IN_PROGRESS" ||
        result.error === "STOCK_BUSY"
      ) {
        notify(t("CheckOut.retryShortly"));
      } else if (pending || response.status >= 500) notifyUncertain();
      else notify(t("CheckOut.error"));
    } catch {
      if (session && !session.current()) return;
      if (unresolvedOrder(attempt.current ?? readPendingOrder()))
        notifyUncertain();
      else notify(t("CheckOut.error"));
    } finally {
      isSubmitting.current = false;
      setSending(false);
      setPendingState(
        pendingAction(
          unresolvedOrder(attempt.current ?? readPendingOrder()),
          session?.key
        )
      );
    }
  };

  useEffect(() => {
    checkoutEntry.current ??= takeCheckoutEntry();
    void refetchProductsInTheCart({ locale: language });
    return promo.connect();
  }, [cart, language, promo, refetchProductsInTheCart]);

  useEffect(() => {
    if (!checkoutEntry.current || customer?.status === "loading") return;
    return when(
      () =>
        !cart.refreshing &&
        !promo.blocked &&
        !cart.personal?.blocked &&
        (!pricingVersion || cart.personal.active),
      () => {
        if (checkoutEntry.current)
          trackCheckoutEntry(cart, checkoutEntry.current);
        checkoutEntry.current = null;
      }
    );
  }, [cart, customer?.status, pricingVersion, promo]);

  return {
    handleSubmit,
    hasPendingOrder: pendingState !== null,
    lookupOnly,
    pricingVersion,
    paused,
    limitedUntil,
    sending,
    review,
    reviewMessage:
      review &&
      {
        unused: notices.reviewUnused,
        session: accountUnavailable
          ? notices.reviewGuest
          : buyer || customer?.status === "loading"
            ? notices.reviewCurrent
            : notices.reviewSession,
        access: notices.reviewAccess
      }[review],
    startNew
  };
}

function focusReview(
  element: HTMLDivElement | null,
  block: "center" | "start" = "center"
) {
  if (!element) return;
  element.focus({ preventScroll: true });
  element.scrollIntoView({ block });
}

function useRestartGuard() {
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  return (restart: ReactMouseEvent<HTMLButtonElement>) => {
    stop.current?.();
    if (!restart.detail) return;
    const view = restart.currentTarget.ownerDocument.defaultView;
    if (!view) return;
    const { clientX, clientY } = restart;
    let last = restart.timeStamp;
    const clear = () => {
      view.removeEventListener("pointerdown", onPointerDown, true);
      view.removeEventListener("click", onClick, true);
      view.clearTimeout(timer);
      stop.current = null;
    };
    let timer = view.setTimeout(clear, RESTART_CLEANUP_MS);
    const repeat = (event: MouseEvent) => {
      if (event.timeStamp - last >= REPEAT_CLICK_MS) {
        clear();
        return false;
      }
      if (
        Math.hypot(event.clientX - clientX, event.clientY - clientY) >
        REPEAT_CLICK_RADIUS_PX
      )
        return false;
      last = event.timeStamp;
      view.clearTimeout(timer);
      timer = view.setTimeout(clear, RESTART_CLEANUP_MS);
      return true;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.isPrimary && event.button === 0) repeat(event);
    };
    const onClick = (event: MouseEvent) => {
      if (event.detail > 0 && repeat(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    view.addEventListener("pointerdown", onPointerDown, true);
    view.addEventListener("click", onClick, true);
    stop.current = clear;
  };
}

function usePackingPreferences() {
  const [paymentMethod, setPaymentMethod] = useState<"cod" | "transfer">("cod");
  const [noCall, setNoCall] = useState(false);
  return { paymentMethod, setPaymentMethod, noCall, setNoCall };
}

const PackingPreferences = observer(
  ({ order }: { order: ReturnType<typeof usePackingPreferences> }) => {
    const { cart } = useStores();
    const messagesForRead = useCheckoutReadMessages();
    const state = cart.personal?.quote?.packingState;
    if (state !== "estimated" && state !== "unknown") return null;
    return (
      <fieldset className="min-w-0 border-t border-secondary pt-2">
        <legend className="font-bold">{messagesForRead.paymentMethod}</legend>
        {(["cod", "transfer"] as const).map((method) => (
          <label
            key={method}
            className="flex min-h-11 cursor-pointer items-center gap-3"
          >
            <input
              type="radio"
              name="paymentMethod"
              value={method}
              checked={method === order.paymentMethod}
              onChange={() => order.setPaymentMethod(method)}
              className="size-4 accent-primary-text"
            />
            {messagesForRead[method]}
          </label>
        ))}
        <p className="text-sm text-black/70">
          {order.paymentMethod === "transfer"
            ? messagesForRead.transferInfo
            : messagesForRead.codInfo}
        </p>
        <label className="mt-2 flex min-h-11 cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            className="size-4 accent-primary-text"
            checked={order.noCall}
            onChange={(event) => order.setNoCall(event.target.checked)}
          />
          {messagesForRead.noCall}
        </label>
        {order.noCall && (
          <p className="text-sm">{messagesForRead.noCallInfo}</p>
        )}
      </fieldset>
    );
  }
);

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
  const messagesForRead = useCheckoutReadMessages();
  const [save, setSave] = useState(false);
  const preferences = usePackingPreferences();
  const summary = useRef<HTMLDivElement>(null);
  const section = useTabVisibility();
  const submitButton = useRef<HTMLButtonElement>(null);
  const guardRestart = useRestartGuard();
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
    onSubmit: (values) => handleSubmit(values, save, preferences),
    validationSchema
  });
  const locked = sending || formik.isSubmitting;
  const patch = buyer && orderDefaults(formik.values, buyer).patch;
  const lookupOnly =
    order.lookupOnly ||
    (hasPendingOrder && formik.values?.mapCheck?.status === "checking");

  const { cart } = useStores();
  const delivery = order.pricingVersion ? formik.values.deliveryType : null;
  useEffect(() => {
    if (order.pricingVersion && delivery)
      return cart.personal.connect(order.pricingVersion, delivery);
  }, [cart, delivery, order.pricingVersion]);

  const defaults = useCheckoutDefaults(
    buyer?.profile ?? null,
    locale,
    formik.setFormikState
  );

  return (
    <section ref={section} className="ph-no-capture flex flex-col gap-6 w-full">
      <Typography tag="h1" text={t("CheckOut.contact")} />
      <span
        role={locked ? "status" : undefined}
        aria-live="polite"
        className="sr-only"
      >
        {locked &&
          (lookupOnly
            ? messagesForRead.checkingOrder
            : t("Button.Order.pending"))}
      </span>
      {account && session && customer && (
        <fieldset disabled={locked} inert={locked} className="min-w-0">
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
        </fieldset>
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
        aria-busy={locked}
        className="flex gap-6 items-start flex-col lg:flex-row"
      >
        <fieldset
          disabled={locked}
          inert={locked}
          className="flex min-w-0 w-full flex-[60%] flex-col gap-4"
        >
          <ContactForm
            key={defaults.generation}
            formik={formik}
            sending={sending}
            reviewPending={hasPendingOrder && !order.review}
            submitButton={submitButton}
            privateLookup={Boolean(account)}
            onEdit={(field) => {
              defaults.edit(field);
              setSave(false);
            }}
          />
          {buyer && !hasPendingOrder && (
            <PackingPreferences order={preferences} />
          )}
          {buyer &&
            account &&
            patch &&
            (!patch.defaultDelivery ||
              !defaultsStored(buyer.profile, patch)) && (
              <NextIntlClientProvider
                locale={locale}
                timeZone="Europe/Kyiv"
                messages={account.messages}
              >
                <SaveDefault
                  checked={save}
                  available={Boolean(patch.defaultDelivery)}
                  unverified={Boolean(
                    formik.values.selectedCity?.unverified ||
                      formik.values.selectedBranch
                  )}
                  onChange={setSave}
                />
              </NextIntlClientProvider>
            )}
        </fieldset>
        <OrderAmount
          showItems
          handleCheckout={formik.submitForm}
          summaryRef={summary}
          submitButton={submitButton}
          title={t("CheckOut.your-order")}
          textButton={t("Button.Order.text")}
          pendingText={t("Button.Order.pending")}
          isSubmitting={locked}
          hasPendingOrder={hasPendingOrder}
          lookupOnly={lookupOnly}
          manualDeliveryHint={
            formik.values?.mapCheck?.status === "offline"
              ? t("ContactForm.branchMap.offline")
              : undefined
          }
          checkingAccount={customer?.status === "loading"}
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
              <p>{order.reviewMessage}</p>
              {order.review !== "unused" && (
                <button
                  type="button"
                  className="min-h-11 font-medium underline underline-offset-4 disabled:opacity-60"
                  disabled={sending || customer?.status === "loading"}
                  onClick={(event) => {
                    guardRestart(event);
                    const target = summary.current;
                    if (
                      target &&
                      !target.ownerDocument.hidden &&
                      event.currentTarget.parentElement?.contains(
                        target.ownerDocument.activeElement
                      )
                    )
                      focusReview(target, "start");
                    order.startNew();
                  }}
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
