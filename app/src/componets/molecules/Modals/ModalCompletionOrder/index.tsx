import { Button } from "@/componets/atoms/Button";
import { Modal } from "@/componets/atoms/Modal";
import { NextIntlClientProvider, useLocale, useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { FC, useEffect, useId, useState } from "react";

import { useCheckoutReadMessages } from "@/hooks/useCheckoutReadMessages";
import type { OrderConfirmation } from "@/lib/customerDelivery";
import { useRouter } from "@/utils/navigation";

const AfterOrder = dynamic(() =>
  import("@/componets/organisms/AccountCheckout/AfterOrder").then(
    (module) => module.AfterOrder
  )
);

const OrderDialog = dynamic(() =>
  import("@/componets/organisms/OrderDialog").then(
    (module) => module.OrderDialog
  )
);

export interface ModalCompletionOrderProps {
  data?: OrderConfirmation & { signingIn: () => void };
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
  const messages = useCheckoutReadMessages();
  const router = useRouter();
  const [pending, setPending] = useState(data?.result);
  const [showOrder, setShowOrder] = useState(false);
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
    if (!data?.basketChanged) router.replace("/");
    onClose();
  };
  const dismiss = data && pending ? undefined : handleReturnToShopping;
  if (open && showOrder && data?.orderRef)
    return (
      <NextIntlClientProvider
        locale={locale}
        timeZone="Europe/Kyiv"
        messages={data.messages}
      >
        <OrderDialog
          orderRef={data.orderRef}
          sessionVersion={data.details?.owner}
          onClose={() => setShowOrder(false)}
          onNavigate={onClose}
        />
      </NextIntlClientProvider>
    );

  return (
    <Modal
      labelledBy={titleId}
      classes={{
        wrapper: "ph-no-capture ph-mask rr-block",
        container:
          "flex flex-col items-center w-full gap-6 max-w-xl md:!max-h-[90dvh] [&>*]:shrink-0"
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
          {data?.confirmation ?? t("accepted")} <br />
          {data?.noCall && (
            <>
              {messages.followOrder}
              {data.basketChanged && <br />}
            </>
          )}
          {data?.basketChanged
            ? messages.previousBasketAccepted
            : !data?.noCall && t("managerContact")}
        </h2>
      </Modal.Body>
      {data?.details && (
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
      {data?.orderRef && (
        <Button
          type="button"
          color="second"
          disabled={!dismiss}
          full
          onClick={() => setShowOrder(true)}
        >
          {t("viewOrder")}
        </Button>
      )}
      <Modal.Footer className="flex gap-2.5 w-full">
        <Button onClick={dismiss} disabled={!dismiss} full>
          {data?.basketChanged ? messages.backToCheckout : t("backToShopping")}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export { ModalCompletionOrder };
