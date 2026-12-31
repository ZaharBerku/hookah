"use client";

import { Icon } from "@/componets/atoms";
import { observer } from "mobx-react-lite";
import dynamic from "next/dynamic";
import { type ComponentType, type FC, useEffect, useState } from "react";

import { useStores } from "@/hooks";

import {
  ModalCompletionOrder,
  type ModalCompletionOrderProps
} from "./ModalCompletionOrder";
import { ModalCookies, type ModalCookiesProps } from "./ModalCookies";
import {
  ModalDeleteProductFromCart,
  type ModalDeleteProductFromCartProps
} from "./ModalDeleteProductFromCart";
import type { ModalFilterProps } from "./ModalFilter";
import {
  ModalProductAddToCart,
  type ModalProductAddToCartProps
} from "./ModalProductAddToCart";

const includeModal: Record<string, ComponentType<any>> = {
  ModalDeleteProductFromCart,
  ModalCookies,
  ModalCompletionOrder,
  ModalProductAddToCart,
  ModalFilter: dynamic(
    () => import("./ModalFilter").then((module) => module.ModalFilter),
    { ssr: false }
  )
};

export type ModalTypes =
  | ModalCookiesProps
  | ModalDeleteProductFromCartProps
  | ModalCompletionOrderProps
  | ModalProductAddToCartProps
  | ModalFilterProps;

export type ModalType =
  | "ModalDeleteProductFromCart"
  | "ModalCookies"
  | "ModalCompletionOrder"
  | "ModalProductAddToCart"
  | "ModalFilter";

type ModalComponentProps = {
  account?: boolean;
  name: ModalType;
  data: any;
  closeModal: (name: ModalType) => void;
  isOpen: boolean;
  modalProps?: ModalTypes;
};

export default includeModal;

const ModalComponent: FC<ModalComponentProps> = ({
  name,
  account,
  data,
  closeModal,
  isOpen,
  modalProps
}) => {
  const ModalSelected = includeModal[name];
  return (
    <ModalSelected
      {...(name === "ModalProductAddToCart" && { account })}
      data={data}
      onClose={() => closeModal(name)}
      open={isOpen}
      {...modalProps}
    />
  );
};

const Modals = observer(({ account }: { account?: boolean }) => {
  const { modal } = useStores();
  const [isClient, setState] = useState(false);

  useEffect(() => {
    setState(true);
  }, []);

  if (modal.isShowSpinner) {
    return (
      <div className="fixed inset-0 flex items-center justify-center backdrop-blur-md bg-black bg-opacity-20 z-[1000]">
        <Icon type="SpinnerIcon" className="w-20 h-20 animate-spin" />
      </div>
    );
  }

  if (!modal.types || !isClient) {
    return null;
  }

  return (
    <>
      {(Object.entries(modal.types) as [ModalType, boolean][]).map(
        ([name, isOpen]) => {
          return (
            <ModalComponent
              key={name}
              account={account}
              name={name}
              isOpen={isOpen}
              data={modal.data?.[name]}
              modalProps={modal.props?.[name]}
              closeModal={modal.closeModal}
            />
          );
        }
      )}
    </>
  );
});

export { Modals };
