"use client";

import { Button, Icon } from "@/componets/atoms";
import { Menu } from "@/componets/molecules";
import cx from "clsx";
import { useEffect, useLayoutEffect, useRef } from "react";

import { useMediaQuery } from "@/hooks";
import { focusableIn } from "@/hooks/useDialogFocus";
import { useCatalogOpen } from "@/hooks/useMenuOpen";
import { OPEN_CATALOG_EVENT, menuSourceOf } from "@/lib/mobileUi";
import { trackCatalogMenuOpen } from "@/lib/storefrontAnalytics";
import { MOBILE_MEDIA } from "@/utils/breakpoints";

const menuId = "desktop-catalog";
const buttonId = "desktop-catalog-button";
const focusButton = () => document.getElementById(buttonId)?.focus();

const Catalog = () => {
  const [open, setOpen] = useCatalogOpen();

  const handleToggle = () => {
    if (!open) trackCatalogMenuOpen("header_button");
    setOpen(!open);
  };

  useEffect(() => {
    const handleOpen = (event: Event) => {
      trackCatalogMenuOpen(menuSourceOf(event));
      setOpen(true);
      focusButton();
    };
    window.addEventListener(OPEN_CATALOG_EVENT, handleOpen);
    return () => window.removeEventListener(OPEN_CATALOG_EVENT, handleOpen);
  }, [setOpen]);

  const dismiss = () => {
    setOpen(false);
    focusButton();
  };

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-10 hidden md:block"
          onClick={() => setOpen(false)}
        ></div>
      )}
      <div
        className="max-w-36 w-full hidden md:block"
        onKeyDown={(event) => {
          if (event.defaultPrevented || !open) return;
          if (event.key === "Escape") dismiss();
          if (event.key === "Tab" && !event.shiftKey) {
            const panel = document.getElementById(menuId);
            const first = panel && focusableIn(panel)[0];
            if (first) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <Button
          id={buttonId}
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
      </div>
    </>
  );
};

const CatalogPanel = () => {
  const [open, setOpen] = useCatalogOpen();
  const isMobile = useMediaQuery(MOBILE_MEDIA);
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const header = document.querySelector("[data-store-header]");
    const panel = panelRef.current;
    if (!open || !header || !panel) return;
    const position = () => {
      panel.style.top = `${header.getBoundingClientRect().bottom}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(header, { box: "border-box" });
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
    };
  }, [open]);

  const dismiss = () => {
    setOpen(false);
    focusButton();
  };

  return (
    <div
      ref={panelRef}
      id={menuId}
      hidden={!open}
      className="fixed inset-x-0 z-50 mx-auto max-w-screen-xl max-md:hidden"
      onKeyDown={(event) => {
        if (event.defaultPrevented) return;
        if (event.key === "Escape") dismiss();
        if (event.key !== "Tab") return;
        const items = focusableIn(event.currentTarget);
        if (event.shiftKey && event.target === items[0]) {
          event.preventDefault();
          focusButton();
        } else if (
          !event.shiftKey &&
          event.target === items[items.length - 1]
        ) {
          const button = document.getElementById(buttonId);
          const header = button?.closest("header");
          if (!button || !header) return;
          const controls = focusableIn(header);
          const next = controls[controls.indexOf(button) + 1];
          if (next) {
            event.preventDefault();
            setOpen(false);
            next.focus();
          }
        }
      }}
    >
      <Menu
        closed={!open || isMobile}
        handleClose={dismiss}
        onEscape={dismiss}
        classes={{ wrapper: "absolute left-4 -top-2" }}
      />
    </div>
  );
};

export { Catalog, CatalogPanel };
