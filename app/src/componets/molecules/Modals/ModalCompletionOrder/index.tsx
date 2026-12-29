import { Button } from "@/componets/atoms/Button";
import { Modal } from "@/componets/atoms/Modal";
import type { CompletionProps } from "@/componets/organisms/AccountCheckout/AfterOrder";
import { NextIntlClientProvider, useLocale, useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { FC, useEffect, useId, useState } from "react";

import { useRouter } from "@/utils/navigation";

const AfterOrder = dynamic(() =>
  import("@/componets/organisms/AccountCheckout/AfterOrder").then(
    (module) => module.AfterOrder
  )
);

export interface ModalCompletionOrderProps {
  data?: CompletionProps;
  onClose: () => void;
  open: boolean;
}

const ModalCompletionOrder: FC<ModalCompletionOrderProps> = ({
  open,
  data,
  onClose
}) => {
  const titleId = useId();
  const locale = useLocale();
  const t = useTranslations("CheckOut");
  const router = useRouter();
  const [pending, setPending] = useState(data?.result);
  useEffect(() => {
    if (!pending) return;
    let current = true;
    const done = () => {
      if (current) setPending(undefined);
    };
    pending.then(done, done);
    return () => {
      current = false;
    };
  }, [pending]);
  const handleReturnToShopping = () => {
    router.replace("/");
    onClose();
  };
  const dismiss = data && pending ? undefined : handleReturnToShopping;

  return (
    <Modal
      labelledBy={titleId}
      classes={{
        wrapper: "ph-no-capture ph-mask rr-block",
        container:
          "flex flex-col items-center w-full gap-6 max-w-xl [&>*]:shrink-0"
      }}
      open={open}
      onClose={dismiss}
    >
      <Modal.Header
        classes={{
          wrapperHeader: "flex justify-center items-center"
        }}
      >
        <div
          className={
            data ? "relative h-28 w-full" : "max-w-80 relative h-80 w-full"
          }
        >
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
          {t("accepted")} <br /> {t("managerContact")}
        </h2>
      </Modal.Body>
      {data && (
        <div className="w-full">
          <NextIntlClientProvider
            locale={locale}
            timeZone="Europe/Kyiv"
            messages={data.messages}
          >
            <AfterOrder {...data} onSaving={setPending} />
          </NextIntlClientProvider>
        </div>
      )}
      <Modal.Footer className="flex gap-2.5 w-full">
        <Button onClick={dismiss} disabled={!dismiss} full>
          {t("backToShopping")}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export { ModalCompletionOrder };
