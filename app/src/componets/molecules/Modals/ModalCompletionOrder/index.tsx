import { Button } from "@/componets/atoms/Button";
import { Modal } from "@/componets/atoms/Modal";
import { useTranslations } from "next-intl";
import Image from "next/image";
import { FC, useId } from "react";

import { useRouter } from "@/utils/navigation";

export interface ModalCompletionOrderProps {
  onClose: () => void;
  open: boolean;
}

const ModalCompletionOrder: FC<ModalCompletionOrderProps> = ({
  open,
  onClose
}) => {
  const titleId = useId();
  const t = useTranslations("CheckOut");
  const router = useRouter();
  const handleReturnToShopping = () => {
    router.replace("/");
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
          <Image
            fill
            loading="lazy"
            sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
            className="object-contain"
            unoptimized
            src={"/images/avatar-grass.webp"}
            alt=""
            aria-hidden="true"
          />
        </div>
      </Modal.Header>
      <Modal.Body>
        <h2 id={titleId} className="text-black text-xl text-center font-bold">
          {t("accepted")} <br /> {t("managerContact")}
        </h2>
      </Modal.Body>
      <Modal.Footer className="flex gap-2.5 w-full">
        <Button onClick={handleReturnToShopping} full>
          {t("backToShopping")}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export { ModalCompletionOrder };
