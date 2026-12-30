"use client";

import { Button, Typography } from "@/componets/atoms";
import { CartRefreshNotice } from "@/componets/molecules/CartRefreshNotice";
import { PromocodeField } from "@/componets/organisms";
import { observer } from "mobx-react-lite";
import { useTranslations } from "next-intl";
import { FC, PropsWithChildren } from "react";

import { useStores } from "@/hooks";
import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";
import { formatKop } from "@/lib/formatKop";

interface OrderAmountProps extends PropsWithChildren {
  title: string;
  handleCheckout: () => void;
  textButton: string;
  pendingText?: string;
  isSubmitting?: boolean;
  hasPendingOrder?: boolean;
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
    textButton,
    pendingText,
    isSubmitting,
    hasPendingOrder,
    showItems
  }) => {
    const { cart } = useStores();
    const { promo } = cart;
    const quote = promo.cost;
    const stockBlocked = cart.hasUnavailableItems && !hasPendingOrder;
    const isBlocked =
      !hasPendingOrder &&
      (stockBlocked || promo.blocked || cart.refreshing || cart.refreshFailed);
    const messages = useCheckoutReadMessages();
    const t = useTranslations("OrderAmount");
    const tCart = useTranslations("Cart");
    const { amount, amountWithDiscount } = cart;
    const discount = quote ? 0 : Math.floor(amount - amountWithDiscount);
    const hasPrices = cart.cart.length > 0;
    const showTotal =
      hasPrices &&
      !promo.blocked &&
      !cart.refreshing &&
      !cart.refreshFailed &&
      !cart.missingItems.length;
    if (!Object.keys(cart?.selectedProducts)?.length) {
      return null;
    }
    if (cart.refreshFailed && !hasPrices && !hasPendingOrder) {
      return <CartRefreshNotice />;
    }

    return (
      <div className="px-6 py-5 border-black border w-full border-opacity-10 flex flex-col gap-6 justify-between rounded-3xl flex-[40%]">
        <Typography tag="h3" text={title} />
        {cart.refreshFailed && <CartRefreshNotice />}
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
        {showTotal && (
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
        {quote && quote.totalKop >= quote.regularKop && (
          <p role="status" className="text-sm text-accent-content">
            {quote.packingKop ? messages.packingOffset : messages.noReduction}
          </p>
        )}
        {(hasPrices || promo.input) && (
          <PromocodeField disabled={isSubmitting} />
        )}
        {showTotal && (
          <div
            className="flex justify-between items-center gap-2"
            aria-live="polite"
          >
            <span className="text-lg">
              {quote ? t("labels.withCode") : t("labels.totalSum")}
            </span>
            <span className="text-xl font-bold text-black">
              ₴{quote ? formatKop(quote.totalKop) : amountWithDiscount}
            </span>
          </div>
        )}
        {stockBlocked && (
          <p className="text-sm text-accent-content">
            {tCart("checkoutBlocked")}
          </p>
        )}
        {showItems && (stockBlocked || promo.error === "OUT_OF_STOCK") && (
          <Button as="link" href="/cart" color="second" full>
            {tCart("adjust")}
          </Button>
        )}
        <Button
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
              {pendingText}
            </span>
          ) : (
            textButton
          )}
        </Button>
      </div>
    );
  }
);

export default OrderAmount;
