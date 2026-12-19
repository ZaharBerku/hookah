"use client";

import { Button } from "@/componets/atoms";
import { useTranslations } from "next-intl";
import { FC, MouseEvent } from "react";

import { useStores } from "@/hooks";
import { changeCartQuantity, itemVariantOf } from "@/lib/cartAnalytics";
import { isMiniCartDismissed } from "@/lib/miniCartPrompt";
import type { AddSurface } from "@/lib/storefrontAnalytics";
import { isInStock } from "@/utils/helpers";

import { showAddedToCartToast } from "./AddedToCartToast";

interface BuyButtonProps {
  data: any;
  id: string;
  full?: boolean;
  addSurface?: AddSurface;
}

const listSurface = (): AddSurface =>
  /\/search\/?$/.test(window.location.pathname)
    ? "search_results"
    : "catalog_list";

const BuyButton: FC<BuyButtonProps> = ({
  data,
  id,
  full = true,
  addSurface
}) => {
  const { cart } = useStores();

  const t = useTranslations("Button.Buy");
  const tAdded = useTranslations("ModalProductAddToCart");
  const handleClickBuy = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    changeCartQuantity(
      cart,
      data.compositeId,
      () =>
        cart.addProductToCart({
          id,
          attributes: {
            compositeId: data.compositeId,
            discount: data.discount,
            price: data.price,
            odId: data.odId,
            name: data.name,
            numberOf: data.numberOf,
            itemVariant: itemVariantOf(data)
          }
        }),
      addSurface ?? listSurface(),
      data
    );
    if (isMiniCartDismissed()) {
      showAddedToCartToast({
        added: tAdded("product-add-to-cart"),
        goToCart: tAdded("go-to-cart")
      });
      return;
    }
    cart.openAddedModal(data.compositeId);
  };
  return (
    <Button
      disabled={!isInStock(data.numberOf)}
      onClick={handleClickBuy}
      type="button"
      full={full}
    >
      {t("text")}
    </Button>
  );
};

export { BuyButton };
