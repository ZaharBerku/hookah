"use client";

import { Button, Icon } from "@/componets/atoms";
import { Menu } from "@/componets/molecules";
import cx from "clsx";
import { useId, useRef, useState } from "react";

import { useMediaQuery } from "@/hooks";
import { MOBILE_MEDIA } from "@/utils/breakpoints";

const Catalog = () => {
  const isMobile = useMediaQuery(MOBILE_MEDIA);
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);

  const handleToggle = () => {
    setOpen((currentValue) => !currentValue);
  };

  const handleClose = () => {
    setOpen(false);
  };

  const handleEscape = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-10 hidden md:block"
          onClick={handleToggle}
        ></div>
      )}
      <div className="max-w-36 w-full hidden md:block">
        <Button
          ref={buttonRef}
          onClick={handleToggle}
          type="button"
          aria-expanded={open}
          aria-controls={menuId}
          color="transparent"
          className={
            "relative z-20 flex gap-2 rounded-md px-4 !bg-catalog text-white hover:!bg-primary-base hover:!border-primary-base"
          }
        >
          <Icon
            className={cx({ "fill-white w-6 h-6": open })}
            type={open ? "CloseIcon" : "DarhboardIcon"}
          />
          Каталог
        </Button>
        <div hidden={!open} id={menuId}>
          <Menu
            closed={!open || isMobile}
            handleClose={handleClose}
            onEscape={handleEscape}
            classes={{
              wrapper: "absolute z-20 left-4 top-[calc(100%-0.5rem)]"
            }}
          />
        </div>
      </div>
    </>
  );
};

export { Catalog };
