"use client";

import { Modal, Button, Icon } from "@/componets/atoms";
import { CartCompanionStrip } from "@/componets/molecules/CartCompanionStrip";
import { CartRefreshNotice } from "@/componets/molecules/CartRefreshNotice";
import { ListCartCardSkeleton } from "@/componets/organisms";
import clsx from "clsx";
import { observer } from "mobx-react-lite";
import { useLocale, useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { FC, MouseEvent, useEffect, useId } from "react";

import { useStores } from "@/hooks";
import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";
import { markCheckoutEntry } from "@/lib/cartAnalytics";
import { formatKop } from "@/lib/formatKop";
import { dismissMiniCart } from "@/lib/miniCartPrompt";
import { modalNames } from "@/utils/variables";

const CartAccount = dynamic(
  () =>
    import("../../../organisms/OrderAmount/CartAccount").then(
      (module) => module.CartAccount
    ),
  { ssr: false }
);
const CustomerAmount = dynamic(
  () =>
    import("../../../organisms/OrderAmount/CustomerAmount").then(
      (module) => module.CustomerAmount
    ),
  { ssr: false }
);

const ListCartCard = dynamic(() => import("../../../organisms/ListCartCard"), {
  ssr: false,
  loading: () => <ListCartCardSkeleton />
});

export interface ModalProductAddToCartProps {
  account?: boolean;
  onClose: () => void;
  open: boolean;
  data: { compositeId: string };
}

const ModalProductAddToCart: FC<ModalProductAddToCartProps> = observer(
  ({ open, onClose: closeModal, data, account }) => {
    const titleId = useId();
    const t = useTranslations();
    const messages = useCheckoutReadMessages();
    const { cart, modal } = useStores();
    const locale = useLocale() as "uk" | "ru";
    const { loading, refetchProductsInTheCart } = cart;
    const { promo } = cart;
    const personal = cart.personal?.active ? cart.personal : null;
    const quote = personal ? null : promo.cost;
    const numberOfProductsInCart = cart.calculeteTotalProductQuantity();
    const onClose = () => {
      dismissMiniCart();
      closeModal();
    };

    useEffect(() => {
      void refetchProductsInTheCart({ locale });
      return promo.connect();
    }, [locale, promo, refetchProductsInTheCart]);

    const handleClearCart = () => {
      cart.clearCart();
      onClose();
    };

    const handleOpenModalClearCart = () => {
      modal.data = {
        ...modal.data,
        [modalNames.ModalDeleteProductFromCart]: {
          action: handleClearCart,
          title: t("ModalProductAddToCart.delete-title")
        }
      };
      modal.openModal(modalNames.ModalDeleteProductFromCart);
    };

    return (
      <Modal
        labelledBy={titleId}
        classes={{
          container:
            "ph-no-capture flex flex-col w-full gap-4 max-w-2xl !max-h-[90dvh] !overflow-hidden md:gap-6 [@media(max-height:500px)]:!overflow-auto"
        }}
        open={open}
        onClose={onClose}
      >
        <Modal.Header
          classes={{
            wrapperHeader: "flex justify-start flex-col items-start"
          }}
          onClose={onClose}
        >
          <Button
            icons={{
              iconLeft: (
                <Icon
                  type="BasketIcon"
                  className={clsx("stroke-accent-content w-6 h-6", {
                    "stroke-slate-300": !cart.cart.length
                  })}
                />
              )
            }}
            disabled={!cart.cart.length}
            onClick={handleOpenModalClearCart}
            color="transparent"
            className="text-accent-content underline disabled:!bg-transparent disabled:!text-slate-300"
          >
            {t("Button.DeleteAll.text")}
          </Button>
          <h2 id={titleId} className="text-black text-xl text-center font-bold">
            {t("ModalProductAddToCart.product-add-to-cart")}
          </h2>
        </Modal.Header>
        <Modal.Body className="-mx-2 min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 [@media(max-height:500px)]:flex-none [@media(max-height:500px)]:overflow-visible">
          {account && open && <CartAccount />}
          {cart.refreshFailed && <CartRefreshNotice />}
          <span>
            {t("ModalProductAddToCart.product-in-cart")}:{" "}
            {numberOfProductsInCart}
          </span>
          <div className="border-b border-black border-opacity-10 pb-4 mb-4 md:pb-6 md:mb-6">
            {loading ? (
              <div className="flex justify-center items-center py-36">
                <Icon type="SpinnerIcon" className="w-24 h-24 animate-spin" />
              </div>
            ) : (
              <ListCartCard
                isHideButtonReturnToShopping={true}
                addSurface="mini_cart"
                classes={{
                  wrapper: "!border-none !p-0 rounded-none",
                  list: "!px-2"
                }}
              />
            )}
          </div>
          {personal && <CustomerAmount compact />}
          {promo.input && (
            <div className="flex flex-col items-end text-sm">
              {quote && quote.totalKop >= quote.regularKop && (
                <>
                  <p>
                    {t("OrderAmount.labels.withoutCode")} ₴
                    {formatKop(quote.regularKop)}
                  </p>
                  <p className="text-accent-content">
                    {quote.packingKop
                      ? messages.packingOffset
                      : messages.noReduction}
                  </p>
                </>
              )}
              {promo.blocked && (
                <p role="status">
                  {promo.checking || cart.refreshing
                    ? messages.checking
                    : t("Cart.adjust")}
                </p>
              )}
              <Button
                type="button"
                color="transparent"
                className="text-accent-content underline"
                onClick={() => promo.edit("")}
              >
                {t("Button.Promocode.remove")}
              </Button>
            </div>
          )}
          {data?.compositeId && (
            <CartCompanionStrip
              key={data.compositeId}
              compositeId={data.compositeId}
              onNavigate={onClose}
            />
          )}
        </Modal.Body>
        {!promo.blocked &&
          (!personal || personal.quote?.totalKop != null) &&
          !cart.refreshing &&
          !cart.refreshFailed &&
          !cart.missingItems.length && (
            <>
              {quote && quote.packingKop > 0 && (
                <p className="text-right text-sm">
                  {t("OrderAmount.labels.packing")} ₴
                  {formatKop(quote.packingKop)}
                </p>
              )}
              <div className="flex items-center gap-1 justify-end">
                <span className="text-lg font-bold">
                  {personal?.quote?.packingState === "estimated"
                    ? messages.estimate
                    : quote
                      ? t("OrderAmount.labels.withCode")
                      : t("ModalProductAddToCart.common-sum")}
                  :
                </span>{" "}
                <span className="text-primary-text font-bold text-base-xl-serif">
                  ₴
                  {personal?.quote?.totalKop != null
                    ? formatKop(personal.quote.totalKop)
                    : quote
                      ? formatKop(quote.totalKop)
                      : cart.amountWithDiscount}
                </span>
              </div>
            </>
          )}
        <Modal.Footer className="flex flex-col md:flex-row gap-2.5">
          <Button onClick={onClose} full color="second">
            {t("Button.ContinueShopping.text")}
          </Button>
          <Button
            disabled={!numberOfProductsInCart}
            as="link"
            href="/cart/checkout"
            className={clsx({
              "bg-gradient-primary-disabled": !numberOfProductsInCart
            })}
            onClick={(event: MouseEvent<HTMLAnchorElement>) => {
              markCheckoutEntry("mini_cart", event);
              onClose();
            }}
            full
          >
            {t("Button.FinishOrder.text")}
          </Button>
        </Modal.Footer>
      </Modal>
    );
  }
);

export { ModalProductAddToCart };
