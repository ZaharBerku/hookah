"use client";

import { Button, Icon } from "@/componets/atoms";
import { Menu } from "@/componets/molecules";
import cx from "clsx";
import { useEffect, useId, useRef, useState } from "react";

import { useMediaQuery } from "@/hooks";
import { OPEN_CATALOG_EVENT, menuSourceOf } from "@/lib/mobileUi";
import { trackCatalogMenuOpen } from "@/lib/storefrontAnalytics";
import { MOBILE_MEDIA } from "@/utils/breakpoints";

const Catalog = () => {
  const isMobile = useMediaQuery(MOBILE_MEDIA);
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);

  const handleToggle = () => {
    if (!open) trackCatalogMenuOpen("header_button");
    setOpen(!open);
  };

  useEffect(() => {
    const handleOpen = (event: Event) => {
      trackCatalogMenuOpen(menuSourceOf(event));
      setOpen(true);
      buttonRef.current?.focus();
    };
    window.addEventListener(OPEN_CATALOG_EVENT, handleOpen);
    return () => window.removeEventListener(OPEN_CATALOG_EVENT, handleOpen);
  }, []);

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
      <div
        className="max-w-36 w-full hidden md:block"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented || !open) return;
          handleEscape();
        }}
      >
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
