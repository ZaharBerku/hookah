"use client";

import { Button } from "@/componets/atoms";
import { useTranslations } from "next-intl";
import { FC, MouseEvent } from "react";
import toast from "react-hot-toast";

import { useStores } from "@/hooks";
import { changeCartQuantity, itemVariantOf } from "@/lib/cartAnalytics";
import type { AddSurface } from "@/lib/storefrontAnalytics";
import { isInStock } from "@/utils/helpers";
import { modalNames } from "@/utils/variables";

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
  const { cart, modal } = useStores();

  const t = useTranslations("Button.Buy");
  const handleClickBuy = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    toast.success("Продукт був успішно доданий до корзини");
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
    modal.data = {
      ...modal.data,
      [modalNames.ModalProductAddToCart]: { compositeId: data.compositeId }
    };
    modal.openModal(modalNames.ModalProductAddToCart);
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
