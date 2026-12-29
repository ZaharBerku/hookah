import { Button } from "@/componets/atoms/Button";
import { Modal } from "@/componets/atoms/Modal";
import { useTranslations } from "next-intl";
import { FC, useId } from "react";

import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";
import { useRouter } from "@/utils/navigation";

export interface ModalCompletionOrderProps {
  onClose: () => void;
  open: boolean;
  data?: { confirmation: string; basketChanged: boolean };
}

const ModalCompletionOrder: FC<ModalCompletionOrderProps> = ({
  open,
  onClose,
  data
}) => {
  const titleId = useId();
  const t = useTranslations("CheckOut");
  const messages = useCheckoutReadMessages();
  const router = useRouter();
  const handleReturnToShopping = () => {
    if (!data?.basketChanged) router.replace("/");
    onClose();
  };

  return (
    <Modal
      labelledBy={titleId}
      classes={{
        container:
          "flex flex-col items-center justify-center w-full gap-6 max-w-xl"
      }}
      open={open}
      onClose={handleReturnToShopping}
    >
      <Modal.Header
        classes={{
          wrapperHeader: "flex justify-center items-center"
        }}
      >
        <div className="max-w-80 relative h-80 w-full">
          <img
            loading="lazy"
            decoding="async"
            className="absolute inset-0 h-full w-full object-contain"
            src="/images/avatar-grass.webp"
            alt=""
          />
        </div>
      </Modal.Header>
      <Modal.Body>
        <h2 id={titleId} className="text-black text-xl text-center font-bold">
          {data?.confirmation ?? t("accepted")} <br />
          {data?.basketChanged
            ? messages.previousBasketAccepted
            : t("managerContact")}
        </h2>
      </Modal.Body>
      <Modal.Footer className="flex gap-2.5 w-full">
        <Button onClick={handleReturnToShopping} full>
          {data?.basketChanged ? messages.backToCheckout : t("backToShopping")}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export { ModalCompletionOrder };
