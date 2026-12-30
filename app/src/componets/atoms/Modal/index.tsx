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
import { useKeyboardInset } from "@/hooks/useKeyboardInset";
import { useSheetDrag } from "@/hooks/useSheetDrag";

import { ModalBody } from "./ModalBody";
import { ModalFooter } from "./ModalFooter";
import { ModalHeader } from "./ModalHeader";

interface ModalComponentProps {
  children: ReactNode;
  onClose?: () => void;
  open: boolean;
  classes?: {
    wrapper?: string;
    container?: string;
    background?: string;
  };
  isStopScroll?: boolean;
  labelledBy?: string;
  sheet?: boolean;
  avoidKeyboard?: boolean;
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
  labelledBy,
  sheet = true,
  avoidKeyboard = false
}) => {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef, open, onClose);
  useSheetDrag(dialogRef, open, sheet && Boolean(onClose), onClose);
  useKeyboardInset(wrapperRef, open && sheet && avoidKeyboard);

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
        ref={wrapperRef}
        onClick={() => onClose && onClose()}
        className={clsx(
          sheet
            ? "fixed inset-x-0 bottom-[var(--keyboard-inset,0px)] [--sheet-height:min(90dvh,var(--visible-height,90dvh))] flex justify-center items-end z-[1001] transition-[bottom,top,height] duration-200 ease-out motion-reduce:transition-none md:inset-x-auto md:bottom-auto md:left-1/2 md:w-full md:items-center md:px-4 md:-translate-x-1/2 md:-translate-y-1/2"
            : "fixed left-1/2 top-1/2 w-full flex justify-center items-center px-4 -translate-x-1/2 -translate-y-1/2 z-[1001]",
          sheet &&
            (avoidKeyboard
              ? "md:top-[calc(100dvh_-_var(--keyboard-inset,0px)_-_var(--visible-height,100dvh)_/_2)]"
              : "md:top-1/2"),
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
            sheet
              ? "w-full max-h-[var(--sheet-height)] pt-7 px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] rounded-t-3xl overscroll-contain animate-sheet-up motion-reduce:animate-none md:animate-none md:max-h-11/12 md:px-12 md:py-8 md:rounded-3xl"
              : "w-11/12 md:w-full max-h-11/12 py-6 px-8 md:px-12 md:py-8 rounded-3xl",
            "relative bg-white overflow-auto outline-none",
            classes?.container
          )}
          role="dialog"
          aria-modal="true"
          aria-labelledby={labelledBy}
        >
          {sheet && (
            <div
              aria-hidden="true"
              className="md:hidden absolute top-2.5 left-1/2 -translate-x-1/2 h-1.5 w-10 rounded-full bg-black bg-opacity-20"
            />
          )}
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
