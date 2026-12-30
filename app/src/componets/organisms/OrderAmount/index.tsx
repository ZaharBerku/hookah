"use client";

import { Button, Typography } from "@/componets/atoms";
import { CartRefreshNotice } from "@/componets/molecules/CartRefreshNotice";
import { PromocodeField } from "@/componets/organisms";
import { observer } from "mobx-react-lite";
import { useTranslations } from "next-intl";
import {
  FC,
  type MouseEventHandler,
  PropsWithChildren,
  type Ref,
  useEffect,
  useId,
  useRef
} from "react";

import { useStores } from "@/hooks";
import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";
import { formatKop } from "@/lib/formatKop";

import { CustomerAmount } from "./CustomerAmount";

interface OrderAmountProps extends PropsWithChildren {
  title: string;
  handleCheckout: () => void;
  onClickCapture?: MouseEventHandler<HTMLDivElement>;
  summaryRef?: Ref<HTMLDivElement>;
  submitButton?: Ref<HTMLButtonElement>;
  textButton: string;
  pendingText?: string;
  manualDeliveryHint?: string;
  isSubmitting?: boolean;
  hasPendingOrder?: boolean;
  lookupOnly?: boolean;
  checkingAccount?: boolean;
  showItems?: boolean;
}

const AmountRow = ({ label, value }: { label: string; value: string }) => (
  <li className="flex justify-between items-center gap-3 text-3xs text-black">
    <span className="text-black/60">{label}</span>
    <span className="font-bold text-right">{value}</span>
  </li>
);

const OrderAmount: FC<OrderAmountProps> = observer(
  ({
    children,
    title,
    handleCheckout,
    onClickCapture,
    summaryRef,
    submitButton,
    textButton,
    pendingText,
    manualDeliveryHint,
    isSubmitting,
    hasPendingOrder,
    lookupOnly,
    checkingAccount,
    showItems
  }) => {
    const { cart } = useStores();
    const { promo } = cart;
    const lookup = Boolean(showItems && hasPendingOrder && lookupOnly);
    const personal = !lookup && cart.personal?.active ? cart.personal : null;
    const quote = personal ? null : promo.cost;
    const stockBlocked =
      !hasPendingOrder &&
      (cart.hasUnavailableItems || personal?.error === "OUT_OF_STOCK");
    const stockMessage = useId();
    const deliveryMessage = useId();
    const reviewDelivery = hasPendingOrder && !lookup && manualDeliveryHint;
    const adjust = useRef<HTMLAnchorElement>(null);
    const retry = useRef<HTMLButtonElement>(null);
    const wasSubmitting = useRef(false);
    useEffect(() => {
      const correction = retry.current ?? adjust.current;
      if (
        wasSubmitting.current &&
        !isSubmitting &&
        showItems &&
        !hasPendingOrder &&
        correction &&
        document.activeElement === document.body
      ) {
        correction.focus({ preventScroll: true });
        correction.scrollIntoView({ block: "center" });
      }
      wasSubmitting.current = Boolean(isSubmitting);
    }, [isSubmitting, showItems, hasPendingOrder]);
    const isBlocked =
      !hasPendingOrder &&
      (stockBlocked ||
        personal?.blocked ||
        checkingAccount ||
        promo.blocked ||
        cart.refreshing ||
        cart.refreshFailed);
    const messages = useCheckoutReadMessages();
    const t = useTranslations("OrderAmount");
    const tCart = useTranslations("Cart");
    const { amount, amountWithDiscount } = cart;
    const discount = quote ? 0 : Math.floor(amount - amountWithDiscount);
    const hasPrices = cart.cart.length > 0;
    const showTotal =
      hasPrices &&
      !lookup &&
      !checkingAccount &&
      (!personal || personal.quote?.totalKop != null) &&
      !promo.blocked &&
      !cart.refreshing &&
      !cart.refreshFailed &&
      !cart.missingItems.length;
    if (!Object.keys(cart?.selectedProducts)?.length) {
      return null;
    }
    const failure = cart.refreshFailed && (
      <CartRefreshNotice retryRef={retry} disabled={isSubmitting} />
    );
    if (failure && !hasPrices && !hasPendingOrder) return failure;

    const heading = <Typography tag="h3" text={title} />;
    return (
      <div
        onClickCapture={onClickCapture}
        className="ph-no-capture min-w-0 px-6 py-5 border-black border w-full border-opacity-10 flex flex-col gap-6 justify-between rounded-3xl flex-[40%]"
      >
        {summaryRef ? (
          <div
            ref={summaryRef}
            role="group"
            aria-label={title}
            tabIndex={-1}
            className="scroll-mt-28 focus-visible:outline-offset-4"
          >
            {heading}
          </div>
        ) : (
          heading
        )}
        {failure}
        {children}
        {hasPendingOrder && showItems && (
          <p role="status" className="text-sm">
            {messages.pendingCheck}
          </p>
        )}
        {promo.changed && showTotal && (
          <p role="alert" className="text-sm text-accent-content">
            {messages.promocodeChanged}
          </p>
        )}
        {checkingAccount && !lookup && (
          <p role="status" className="text-sm">
            {messages.checkingPrice}
          </p>
        )}
        {personal && !checkingAccount && (
          <CustomerAmount
            showItems={showItems}
            disabled={isSubmitting}
            retryRef={personal.error === "UNAVAILABLE" ? retry : undefined}
          />
        )}
        {showTotal && !personal && (
          <ul className="flex flex-col w-full gap-4 border-b border-black border-opacity-10 pb-5">
            {quote ? (
              <>
                {showItems &&
                  quote.lines.map((line) => {
                    const product = cart.cart.find(
                      ({ attributes }: any) =>
                        attributes.compositeId === line.compositeId
                    );
                    return (
                      <li className="text-sm" key={line.compositeId}>
                        <span className="font-medium">
                          {product?.attributes.name || line.compositeId}
                        </span>
                        <div className="flex justify-between gap-2">
                          <span>
                            {line.quantity} × ₴{formatKop(line.unitKop)}
                          </span>
                          <span className="font-bold">
                            ₴{formatKop(line.totalKop)}
                          </span>
                        </div>
                        {line.status === "fallback" && (
                          <p className="text-accent-content">{t("fallback")}</p>
                        )}
                      </li>
                    );
                  })}
                <AmountRow
                  label={t("labels.withoutCode")}
                  value={"₴" + formatKop(quote.regularKop)}
                />
                {quote.regularKop > quote.goodsKop && (
                  <AmountRow
                    label={t("labels.goodsDifference")}
                    value={"−₴" + formatKop(quote.regularKop - quote.goodsKop)}
                  />
                )}
                <AmountRow
                  label={t("labels.goods")}
                  value={"₴" + formatKop(quote.goodsKop)}
                />
                {quote.packingKop > 0 && (
                  <AmountRow
                    label={t("labels.packing")}
                    value={"₴" + formatKop(quote.packingKop)}
                  />
                )}
              </>
            ) : (
              <>
                <AmountRow
                  label={t("labels.totalPrice")}
                  value={"₴" + amount}
                />
                {discount > 0 && (
                  <AmountRow
                    label={t("labels.discount")}
                    value={"−₴" + discount}
                  />
                )}
              </>
            )}
            <AmountRow
              label={t("labels.deliveryCost")}
              value={t("labels.deliveryByTariff")}
            />
          </ul>
        )}
        {!lookup && quote && quote.totalKop >= quote.regularKop && (
          <p role="status" className="text-sm text-accent-content">
            {quote.packingKop ? messages.packingOffset : messages.noReduction}
          </p>
        )}
        {(hasPrices || promo.input) && (
          <PromocodeField disabled={isSubmitting} lookup={lookup} />
        )}
        {showTotal && (
          <div
            className="flex justify-between items-center gap-2"
            aria-live="polite"
          >
            <span className="text-lg">
              {personal?.quote?.packingState === "estimated"
                ? messages.estimate
                : quote
                  ? t("labels.withCode")
                  : t("labels.totalSum")}
            </span>
            <span className="text-xl font-bold text-black">
              ₴
              {personal?.quote?.totalKop != null
                ? formatKop(personal.quote.totalKop)
                : quote
                  ? formatKop(quote.totalKop)
                  : amountWithDiscount}
            </span>
          </div>
        )}
        {stockBlocked && (
          <p id={stockMessage} className="text-sm text-accent-content">
            {tCart("checkoutBlocked")}
          </p>
        )}
        {showItems &&
          !hasPendingOrder &&
          (stockBlocked || promo.error === "OUT_OF_STOCK") && (
            <Button
              as="link"
              href="/cart"
              ref={adjust}
              aria-describedby={stockBlocked ? stockMessage : undefined}
              color="second"
              full
            >
              {tCart("adjust")}
            </Button>
          )}
        {reviewDelivery && (
          <p id={deliveryMessage} className="text-sm">
            {manualDeliveryHint}
          </p>
        )}
        <Button
          ref={submitButton}
          aria-describedby={reviewDelivery ? deliveryMessage : undefined}
          className={"!min-h-11 md:!min-h-12"}
          type="button"
          onClick={handleCheckout}
          disabled={isBlocked || isSubmitting}
          aria-busy={isSubmitting || undefined}
          full
        >
          {isSubmitting && pendingText ? (
            <span className="flex items-center justify-center gap-2">
              <span
                aria-hidden="true"
                className="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin motion-reduce:animate-none"
              />
              {lookup ? messages.checkingOrder : pendingText}
            </span>
          ) : lookup ? (
            messages.checkOrder
          ) : (
            textButton
          )}
        </Button>
      </div>
    );
  }
);

export default OrderAmount;
