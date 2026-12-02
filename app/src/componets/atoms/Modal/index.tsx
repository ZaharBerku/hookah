"use client";

import clsx from "clsx";
import {
  FC,
  ReactNode,
  useEffect,
  useRef,
  MouseEvent,
  TouchEvent
} from "react";

import { useDialogFocus } from "@/hooks/useDialogFocus";

import { ModalBody } from "./ModalBody";
import { ModalFooter } from "./ModalFooter";
import { ModalHeader } from "./ModalHeader";

interface ModalComponentProps {
  children: ReactNode;
  onClose: () => void;
  open: boolean;
  classes?: {
    wrapper?: string;
    container?: string;
    background?: string;
  };
  isStopScroll?: boolean;
  labelledBy?: string;
}

interface ModalComponentType extends ModalComponentProps {
  displayName?: string;
}

const ModalComponent: FC<ModalComponentType> = ({
  children,
  classes,
  onClose,
  open,
  isStopScroll,
  labelledBy
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, open, onClose);

  const handleClick = (
    event: MouseEvent<HTMLDivElement> | TouchEvent<HTMLDivElement>
  ) => {
    event.stopPropagation();
  };

  useEffect(() => {
    if (open && !isStopScroll) {
      document.body.style.overflow = "hidden";
      document.body.style.touchAction = "none";
    } else {
      document.body.style.overflow = "visible";
      document.body.style.touchAction = "auto";
    }
    return () => {
      document.body.style.overflow = "visible";
      document.body.style.touchAction = "auto";
    };
  }, [open]);

  if (!open) {
    return null;
  }
  return (
    <>
      <div
        onClick={() => onClose && onClose()}
        // onTouchEnd={() => onClose && onClose()}
        className={clsx(
          "fixed inset-0 backdrop-blur-md bg-black bg-opacity-20 z-[1000]",
          classes?.background
        )}
      ></div>
      <div
        onClick={() => onClose && onClose()}
        className={clsx(
          "fixed left-1/2 top-1/2 w-full flex justify-center items-center px-4 -translate-x-1/2 -translate-y-1/2 z-[1001]",
          classes?.wrapper
        )}
      >
        <div
          ref={dialogRef}
          tabIndex={-1}
          onClick={handleClick}
          // onTouchEnd={handleClick}
          // onTouchStart={handleClick}
          className={clsx(
            "w-11/12 md:w-full max-h-11/12 py-6 px-8 md:px-12 md:py-8 relative rounded-3xl bg-white overflow-auto outline-none",
            classes?.container
          )}
          role="dialog"
          aria-modal="true"
          aria-labelledby={labelledBy}
        >
          {children}
        </div>
      </div>
    </>
  );
};

ModalComponent.displayName = "Modal";
ModalHeader.displayName = "Modal.Header";
ModalBody.displayName = "Modal.Body";
ModalFooter.displayName = "Modal.Footer";

export const Modal = Object.assign(ModalComponent, {
  Header: ModalHeader,
  Body: ModalBody,
  Footer: ModalFooter
});
