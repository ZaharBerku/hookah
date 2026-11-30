"use client";

import { Icon } from "@/componets/atoms";
import { observer } from "mobx-react-lite";
import dynamic from "next/dynamic";
import { type ComponentType, type FC, useEffect, useState } from "react";

import { useStores } from "@/hooks";

import type { ModalCompletionOrderProps } from "./ModalCompletionOrder";
import type { ModalCookiesProps } from "./ModalCookies";
import type { ModalDeleteProductFromCartProps } from "./ModalDeleteProductFromCart";
import type { ModalFilterProps } from "./ModalFilter";
import type { ModalProductAddToCartProps } from "./ModalProductAddToCart";

const includeModal: Record<string, ComponentType<any>> = {
  ModalDeleteProductFromCart: dynamic(
    () =>
      import("./ModalDeleteProductFromCart").then(
        (module) => module.ModalDeleteProductFromCart
      ),
    { ssr: false }
  ),
  ModalCookies: dynamic(
    () => import("./ModalCookies").then((module) => module.ModalCookies),
    { ssr: false }
  ),
  ModalCompletionOrder: dynamic(
    () =>
      import("./ModalCompletionOrder").then(
        (module) => module.ModalCompletionOrder
      ),
    { ssr: false }
  ),
  ModalProductAddToCart: dynamic(
    () =>
      import("./ModalProductAddToCart").then(
        (module) => module.ModalProductAddToCart
      ),
    { ssr: false }
  ),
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
  name: ModalType;
  data: any;
  closeModal: (name: ModalType) => void;
  isOpen: boolean;
  modalProps?: ModalTypes;
};

export default includeModal;

const ModalComponent: FC<ModalComponentProps> = ({
  name,
  data,
  closeModal,
  isOpen,
  modalProps
}) => {
  const ModalSelected = includeModal[name];
  return (
    <ModalSelected
      data={data}
      onClose={() => closeModal(name)}
      open={isOpen}
      {...modalProps}
    />
  );
};

const Modals = observer(() => {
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
