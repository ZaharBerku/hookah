"use client";

import { Icon, Typography } from "@/componets/atoms";
import {
  ListCartCardSkeleton,
  OrderAmountSkeleton,
  WrapperWithBreadcrumb
} from "@/componets/organisms";
import { observer } from "mobx-react-lite";
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";

import { useStores } from "@/hooks";
import { readPendingOrderKey } from "@/utils/helpers";
import { useRouter } from "@/utils/navigation";

const ListCartCard = dynamic(() => import("../organisms/ListCartCard"), {
  ssr: false,
  loading: () => <ListCartCardSkeleton />
});

const OrderAmount = dynamic(() => import("../organisms/OrderAmount"), {
  ssr: false,
  loading: () => <OrderAmountSkeleton />
});

const CartPage = observer(() => {
  const { cart } = useStores();
  const { loading, refetchProductsInTheCart } = cart;

  const router = useRouter();
  const t = useTranslations();
  const [hasPendingOrder, setHasPendingOrder] = useState(false);
  const handleCheckout = () => {
    router.push("/cart/checkout");
  };

  useEffect(() => {
    setHasPendingOrder(readPendingOrderKey() !== null);
    refetchProductsInTheCart();
  }, []);

  return (
    <WrapperWithBreadcrumb>
      <section className="relative flex flex-col gap-4 w-full">
        <Typography tag="h1" text={t("Breadcrumb.cart")} />
        {loading ? (
          <div className="flex justify-center items-center py-36">
            <Icon type="SpinnerIcon" className="w-24 h-24 animate-spin" />
          </div>
        ) : (
          <div className="flex gap-5 flex-col lg:flex-row">
            <ListCartCard />
            <OrderAmount
              textButton={t("Button.Buy.text")}
              handleCheckout={handleCheckout}
              title={t("Cart.sum")}
              hasPendingOrder={hasPendingOrder}
            />
          </div>
        )}
      </section>
    </WrapperWithBreadcrumb>
  );
});

export { CartPage };
