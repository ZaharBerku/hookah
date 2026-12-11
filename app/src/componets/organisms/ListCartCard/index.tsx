"use client";

import { Button, List } from "@/componets/atoms";
import { CartCard } from "@/componets/organisms";
import clsx from "clsx";
import { observer } from "mobx-react-lite";
import { useTranslations } from "next-intl";
import { FC } from "react";

import { useStores } from "@/hooks";
import type { AddSurface } from "@/lib/storefrontAnalytics";
import { getAvailableQuantity } from "@/utils/helpers";
import { effectiveDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";
import { imageAlt } from "@/utils/helpers/imageAlt";
import { useRouter } from "@/utils/navigation";
import { getProductHref } from "@/utils/seo/productPath";

interface ListCartCardProps {
  isHideButtonReturnToShopping?: boolean;
  addSurface?: AddSurface;
  classes?: {
    wrapper?: string;
    list?: string;
  };
}

const ListCartCard: FC<ListCartCardProps> = observer(
  ({ isHideButtonReturnToShopping, addSurface = "cart_page", classes }) => {
    const router = useRouter();
    const { cart } = useStores();
    const t = useTranslations("Cart");
    const tCheckOut = useTranslations("CheckOut");

    const handleBack = () => {
      router.push("/");
    };

    return (
      <div
        className={clsx(
          "px-6 py-5 border-black border flex flex-col justify-center items-center border-opacity-10 rounded-3xl h-full flex-[60%]",
          classes?.wrapper
        )}
      >
        {Boolean(cart.cart.length) && (
          <List className={clsx("w-full", classes?.list)}>
            {cart.cart.map((item: any) => {
              const product = item.attributes;
              const available = getAvailableQuantity(product.numberOf);
              const quantity =
                cart?.selectedProducts[product.compositeId]?.quantity;
              return (
                <List.Item
                  key={item.id}
                  className="border-b last:border-none border-black border-opacity-10"
                >
                  <CartCard
                    compositeId={product.compositeId}
                    image={{
                      cmsImage: product.previewImage?.data?.attributes,
                      alt: imageAlt(
                        product.previewImage?.data?.attributes?.alternativeText,
                        product.name
                      )
                    }}
                    price={product.price}
                    discount={effectiveDiscount(product)}
                    name={product.name}
                    href={getProductHref(product)}
                    availabilityQuantity={available}
                    quantity={quantity}
                    addSurface={addSurface}
                  />
                  {quantity > available && (
                    <p className="pb-4 text-sm text-accent-content">
                      {available
                        ? t("limitedStock", { count: available })
                        : t("outOfStock")}
                    </p>
                  )}
                </List.Item>
              );
            })}
          </List>
        )}
        {!isHideButtonReturnToShopping && (
          <div className="pt-5 border-black border-opacity-10 border-t">
            <Button
              onClick={handleBack}
              color="second"
              className="border-black border-opacity-30 px-15 "
            >
              {tCheckOut("backToShopping")}
            </Button>
          </div>
        )}
      </div>
    );
  }
);

export default ListCartCard;
