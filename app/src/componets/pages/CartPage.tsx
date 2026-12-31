"use client";

import { Typography } from "@/componets/atoms";
import { CartPageCompanions } from "@/componets/molecules/CartCompanionStrip";
import {
  ListCartCardSkeleton,
  OrderAmountSkeleton
} from "@/componets/organisms";
import { observer } from "mobx-react-lite";
import { useLocale, useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";

import { useStores } from "@/hooks";
import { markCheckoutEntry } from "@/lib/cartAnalytics";
import { unresolvedOrder } from "@/utils/helpers/pendingOrder";
import { useRouter } from "@/utils/navigation";

const CartAccount = dynamic(
  () =>
    import("../organisms/OrderAmount/CartAccount").then(
      (module) => module.CartAccount
    ),
  { ssr: false }
);

const ListCartCard = dynamic(() => import("../organisms/ListCartCard"), {
  ssr: false,
  loading: () => <ListCartCardSkeleton />
});

const OrderAmount = dynamic(() => import("../organisms/OrderAmount"), {
  ssr: false,
  loading: () => <OrderAmountSkeleton />
});

const CartPage = observer(({ account }: { account?: boolean }) => {
  const { cart } = useStores();
  const { loading, refetchProductsInTheCart } = cart;

  const router = useRouter();
  const locale = useLocale() as "uk" | "ru";
  const t = useTranslations();
  const [hasPendingOrder, setHasPendingOrder] = useState(false);
  const handleCheckout = () => {
    if (
      !hasPendingOrder &&
      (cart.promo.syncCookie() ||
        cart.promo.blocked ||
        cart.personal?.blocked ||
        cart.refreshing)
    )
      return;
    markCheckoutEntry("cart_page");
    router.push("/cart/checkout");
  };

  useEffect(() => {
    setHasPendingOrder(unresolvedOrder() !== null);
    void refetchProductsInTheCart({ locale });
    return cart.promo.connect();
  }, [cart.promo, locale, refetchProductsInTheCart]);

  return (
    <section className="relative flex flex-col gap-4 w-full">
      {account && <CartAccount />}
      <Typography tag="h1" text={t("Breadcrumb.cart")} />
      {loading ? (
        <div className="flex gap-5 flex-col lg:flex-row">
          <ListCartCardSkeleton />
          <OrderAmountSkeleton />
        </div>
      ) : (
        <div className="flex gap-5 flex-col lg:flex-row">
          <div className="flex min-w-0 flex-[60%] flex-col gap-4">
            <ListCartCard />
            <CartPageCompanions />
          </div>
          <OrderAmount
            textButton={t("Button.Buy.text")}
            handleCheckout={handleCheckout}
            title={t("Cart.sum")}
            hasPendingOrder={hasPendingOrder}
          />
        </div>
      )}
    </section>
  );
});

export { CartPage };
