import { Icon } from "@/componets/atoms/Icon";
import clsx from "clsx";
import { useTranslations } from "next-intl";
import { FC, PropsWithChildren } from "react";

interface ModalFooterProps extends PropsWithChildren {
  onClose?: () => void;
  classes?: {
    wrapperHeader?: string;
    close?: string;
  };
  displayName?: string;
}

const ModalHeader: FC<ModalFooterProps> = ({ children, classes, onClose }) => {
  const t = useTranslations("A11y");
  return (
    <div className={clsx("w-full", classes?.wrapperHeader)}>
      {onClose && (
        <button
          onClick={onClose}
          onTouchEnd={onClose}
          className={clsx(
            "absolute top-2 right-2 rounded-full hover:bg-white hover:bg-opacity-10 m-1",
            classes?.close
          )}
          aria-label={t("close")}
          type="button"
        >
          <Icon type="CloseIcon" className={"w-6 h-6 fill-black"} />
        </button>
      )}

      {children}
    </div>
  );
};

export { ModalHeader };
