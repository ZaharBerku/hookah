"use client";

import { Button, Icon } from "@/componets/atoms";
import { Menu } from "@/componets/molecules";
import cx from "clsx";
import { useId, useState } from "react";

import { useMediaQuery } from "@/hooks";
import { MOBILE_MEDIA } from "@/utils/breakpoints";

const Catalog = () => {
  const isMobile = useMediaQuery(MOBILE_MEDIA);
  const [open, setOpen] = useState(false);
  const menuId = useId();

  const handleToggle = () => {
    setOpen((currentValue) => !currentValue);
  };

  const handleClose = () => {
    setOpen(false);
  };

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-10 hidden md:block"
          onClick={handleToggle}
        ></div>
      )}
      <div className="relative max-w-36 w-full z-20 hidden md:block">
        <Button
          onClick={handleToggle}
          type="button"
          aria-expanded={open}
          aria-controls={menuId}
          color="transparent"
          className={
            "flex gap-2 rounded-md px-4 !bg-catalog text-white hover:!bg-primary-base hover:!border-primary-base"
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
            classes={{
              wrapper: "absolute top-full mt-2 min-w-74 max-h-[calc(100dvh-8rem)]",
              list: "min-w-74"
            }}
          />
        </div>
      </div>
    </>
  );
};

export { Catalog };
