"use client";

import { Icon } from "@/componets/atoms";
import { SwitchLanguage } from "@/componets/molecules";
import cx from "clsx";
import { observer } from "mobx-react";
import { useLocale, useTranslations } from "next-intl";
import { FC, ReactNode, useEffect, useRef, useState } from "react";

import { useStores } from "@/hooks";
import { useDialogFocus } from "@/hooks/useDialogFocus";
import { useSidebarOpen } from "@/hooks/useMenuOpen";
import { useSwipeMenu } from "@/hooks/useSwipeMenu";
import {
  COLLECTION_LINKS,
  type NavBlock,
  QUICK_LINKS,
  findNavItem,
  navGroups,
  searchNav
} from "@/lib/catalogNav";
import { OPEN_MENU_EVENT, menuSourceOf } from "@/lib/mobileUi";
import {
  trackCatalogMenuOpen,
  trackCategoryNavClick
} from "@/lib/storefrontAnalytics";
import { DESKTOP_MEDIA } from "@/utils/breakpoints";
import { Link } from "@/utils/navigation";
import { NavListType } from "@/utils/types";

import {
  CatalogSearchField,
  CatalogSearchResults,
  useSearchReport
} from "../CatalogSearch";
import { CategoryIcon } from "../CategoryIcon";

interface SidebarPanelProps {
  isCloseBanner?: boolean;
  account?: boolean;
  orders?: boolean;
}

const focusRing =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-text";

const rowClass =
  "flex min-h-[52px] items-center gap-3 border-b border-black border-opacity-10 last:border-none";

const Chevron: FC<{ className?: string }> = ({ className }) => (
  <Icon
    type="ChevronRightIcon"
    className={cx("h-5 w-5 stroke-black stroke-2", className)}
  />
);

interface RowProps {
  item: NavListType;
  block: NavBlock;
  position: number;
  icon?: boolean;
  onNavigate: (block: NavBlock, link: string, position: number) => void;
  onOpen?: (item: NavListType) => void;
  openLabel: string;
}

const Row: FC<RowProps> = ({
  item,
  block,
  position,
  icon,
  onNavigate,
  onOpen,
  openLabel
}) => (
  <li className={rowClass}>
    <Link
      href={item.link}
      onClick={() => onNavigate(block, item.link, position)}
      className={cx(
        "flex min-h-[52px] flex-1 items-center gap-3 rounded-sm text-base text-black",
        icon ? "font-bold" : "font-medium",
        focusRing
      )}
    >
      {icon && (
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-custom-accent-base">
          <CategoryIcon
            sidebar
            link={item.link}
            size={40}
            className="h-8 w-8 object-contain"
          />
        </span>
      )}
      {item.name}
    </Link>
    {item.list && onOpen && (
      <button
        type="button"
        aria-label={openLabel}
        onClick={() => onOpen(item)}
        className={cx(
          "flex h-11 w-11 shrink-0 items-center justify-center rounded-sm",
          focusRing
        )}
      >
        <Chevron />
      </button>
    )}
  </li>
);

interface ViewProps {
  parent: NavListType;
  children: ReactNode;
  hidden?: boolean;
  allLabel: string;
  onNavigate: (block: NavBlock, link: string, position: number) => void;
}

const SubView: FC<ViewProps> = ({
  parent,
  children,
  hidden,
  allLabel,
  onNavigate
}) => (
  <div className={hidden ? "hidden" : "flex flex-col gap-2"}>
    <Link
      href={parent.link}
      onClick={() => onNavigate("menu_sub", parent.link, 1)}
      className={cx(
        "flex min-h-[44px] items-center justify-between gap-3 rounded-sm text-xl font-bold text-black",
        focusRing
      )}
    >
      {parent.name}
      <span className="flex shrink-0 items-center gap-1 text-sm font-medium text-primary-text">
        {allLabel}
        <Chevron className="h-4 w-4 !stroke-primary-text" />
      </span>
    </Link>
    {children}
  </div>
);

const displayed = (section: NavListType) =>
  navGroups(section).flatMap((group) => group.items);

const menuId = "mobile-menu";

const Sidebar = () => {
  const tA11y = useTranslations("A11y");
  const [open, setOpen] = useSidebarOpen();

  const handleToggle = () => {
    if (!open) trackCatalogMenuOpen("header_button");
    setOpen(!open);
  };

  useEffect(() => {
    const handleOpen = (event: Event) => {
      trackCatalogMenuOpen(menuSourceOf(event));
      setOpen(true);
    };
    window.addEventListener(OPEN_MENU_EVENT, handleOpen);
    return () => window.removeEventListener(OPEN_MENU_EVENT, handleOpen);
  }, [setOpen]);

  return (
    <button
      type="button"
      onClick={handleToggle}
      aria-label={tA11y(open ? "closeMenu" : "openMenu")}
      aria-expanded={open}
      aria-controls={menuId}
      className="w-11 h-11 flex flex-col gap-1 justify-center md:hidden after:rounded-full before:rounded-full after:bg-black before:bg-black items-center after:h-0.5 after:w-6 before:w-6 before:h-0.5"
    >
      <span className="w-6 h-0.5 rounded-full bg-black" />
    </button>
  );
};

const SidebarPanel: FC<SidebarPanelProps> = observer((props) => {
  const { isCloseBanner, account, orders } = props;
  const t = useTranslations();
  const tA11y = useTranslations("A11y");
  const tCatalog = useTranslations("Nav.catalog");
  const locale = useLocale();
  const menu: NavListType[] = t.raw("Nav.menu");
  const [open, setOpen] = useSidebarOpen();
  const [path, setPath] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const { banner } = useStores();
  const dialogRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLElement>(null);

  const trail = path.reduce<NavListType[]>((items, link) => {
    const list = items.length ? items[items.length - 1].list : menu;
    const next = list?.find((item) => item.link === link && item.list);
    return next ? [...items, next] : items;
  }, []);
  const section = trail[0] ?? null;
  const deeper = trail.length > 1 ? trail[trail.length - 1] : null;
  const back = trail.length > 1 ? trail[trail.length - 2] : null;
  const searching = query.trim().length > 0;
  const matches = searching ? searchNav(menu, query) : [];
  const flushSearch = useSearchReport(query, matches.length);

  const handleClose = () => setOpen(false);

  const handleNavigate = (block: NavBlock, link: string, position: number) => {
    trackCategoryNavClick(block, link, position, locale);
    handleClose();
  };

  const show = (next: string[]) => {
    setPath(next);
    scrollRef.current?.scrollTo(0, 0);
  };

  useDialogFocus(dialogRef, open, handleClose);
  useSwipeMenu(dialogRef, open, setOpen);

  useEffect(() => {
    if (!open) return;
    const desktop = window.matchMedia(DESKTOP_MEDIA);
    if (desktop.matches) {
      setOpen(false);
      return;
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleChange = () => desktop.matches && setOpen(false);
    desktop.addEventListener("change", handleChange);
    return () => {
      desktop.removeEventListener("change", handleChange);
      document.body.style.overflow = previous;
      setPath([]);
      setQuery("");
    };
  }, [open, setOpen]);

  useEffect(() => {
    if (open) scrollRef.current?.scrollTo(0, 0);
  }, [open, query]);

  const openLabel = (item: NavListType) =>
    tA11y("openSubmenu", { name: item.name });
  const allLabel = tCatalog("whole");

  return (
    <div
      id={menuId}
      ref={dialogRef}
      tabIndex={-1}
      inert={!open}
      role={open ? "dialog" : undefined}
      aria-modal={open ? true : undefined}
      aria-label={open ? tA11y("menu") : undefined}
      className={cx(
        "fixed -translate-x-full block md:hidden transition-all duration-500 inset-0 bg-white z-50 outline-none",
        banner.isCloseBanner || isCloseBanner ? "top-0" : "top-15",
        {
          "translate-x-0": open
        }
      )}
    >
      <div className="max-w-screen-xl m-auto px-4 py-4 relative flex flex-col w-full h-full max-h-full gap-3">
        <div className="flex shrink-0 items-center min-h-[44px] justify-between gap-2">
          {section && !searching ? (
            <button
              type="button"
              onClick={() => show(path.slice(0, -1))}
              className={cx(
                "flex min-h-[44px] items-center gap-2 rounded-sm text-base font-medium text-black",
                focusRing
              )}
            >
              <Chevron className="rotate-180" />
              {back ? back.name : tCatalog("back")}
            </button>
          ) : (
            <p className="text-xl font-bold text-black">{tCatalog("title")}</p>
          )}
          <button
            type="button"
            onClick={handleClose}
            aria-label={tA11y("closeMenu")}
            className={cx(
              "flex h-11 w-11 items-center justify-center rounded-sm",
              focusRing
            )}
          >
            <Icon type="CloseIcon" className="fill-black w-6 h-6" />
          </button>
        </div>

        <CatalogSearchField
          value={query}
          onChange={setQuery}
          className="shrink-0"
        />

        <nav
          ref={scrollRef}
          aria-label={tA11y("menu")}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-4"
        >
          {searching && (
            <CatalogSearchResults
              matches={matches}
              block="menu_list"
              onSelect={() => {
                flushSearch();
                handleClose();
              }}
              linkClassName={cx(
                "flex min-h-[52px] flex-col justify-center border-b border-black border-opacity-10 text-base font-medium",
                focusRing
              )}
            />
          )}

          <div
            className={searching || section ? "hidden" : "flex flex-col gap-4"}
          >
            <ul
              aria-label={tCatalog("quick")}
              className="grid grid-cols-4 gap-2"
            >
              {QUICK_LINKS.map((link, index) => (
                <li key={link}>
                  <Link
                    href={link}
                    onClick={() =>
                      handleNavigate("menu_quick", link, index + 1)
                    }
                    className={cx(
                      "flex h-full flex-col items-center gap-1 rounded-xl bg-custom-accent-base px-1 py-2 text-center text-xs font-medium text-black",
                      focusRing
                    )}
                  >
                    <CategoryIcon
                      link={link}
                      size={40}
                      className="h-10 w-10 object-contain"
                    />
                    {findNavItem(menu, link)?.name}
                  </Link>
                </li>
              ))}
            </ul>

            <ul>
              {menu.map((item, index) => (
                <Row
                  key={item.link}
                  item={item}
                  block="menu_list"
                  position={index + 1}
                  icon
                  onNavigate={handleNavigate}
                  onOpen={(next) => show([next.link])}
                  openLabel={openLabel(item)}
                />
              ))}
            </ul>

            <ul aria-label={tCatalog("links")} className="flex flex-wrap gap-2">
              {COLLECTION_LINKS.map(({ key, link }, index) => (
                <li key={link}>
                  <Link
                    href={link}
                    onClick={() => handleNavigate("menu_list", link, index + 1)}
                    className={cx(
                      "flex h-11 items-center rounded-full border border-secondary px-4 text-sm font-medium text-black",
                      focusRing
                    )}
                  >
                    {tCatalog(key)}
                  </Link>
                </li>
              ))}
            </ul>

            {orders && (
              <Link
                href="/orders"
                prefetch={false}
                onClick={handleClose}
                className={cx(
                  "flex min-h-[52px] items-center gap-3 rounded-sm text-base font-bold text-black",
                  focusRing
                )}
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-custom-accent-base">
                  <Icon type="TruckIcon" className="h-6 w-6" />
                </span>
                {tA11y("orders")}
              </Link>
            )}
            {account && (
              <Link
                href="/account"
                prefetch={false}
                onClick={handleClose}
                className={cx(
                  "flex min-h-[52px] items-center gap-3 rounded-sm text-base font-bold text-black",
                  focusRing
                )}
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-custom-accent-base">
                  <Icon type="UserIcon" className="h-6 w-6" />
                </span>
                {tA11y("account")}
              </Link>
            )}

            <SwitchLanguage variant="segmented" />
          </div>

          {menu.map(
            (item) =>
              item.list && (
                <SubView
                  key={item.link}
                  parent={item}
                  hidden={searching || section !== item || Boolean(deeper)}
                  allLabel={allLabel}
                  onNavigate={handleNavigate}
                >
                  {navGroups(item).map((group) => (
                    <div key={group.key ?? item.link}>
                      {group.key && (
                        <p className="pt-3 text-xs font-bold uppercase tracking-wide text-secondary-base">
                          {tCatalog(`groups.${group.key}`)}
                        </p>
                      )}
                      <ul>
                        {group.items.map((child) => (
                          <Row
                            key={child.link}
                            item={child}
                            block="menu_sub"
                            position={displayed(item).indexOf(child) + 1}
                            onNavigate={handleNavigate}
                            onOpen={(next) => show([item.link, next.link])}
                            openLabel={openLabel(child)}
                          />
                        ))}
                      </ul>
                    </div>
                  ))}
                </SubView>
              )
          )}

          {deeper && !searching && (
            <SubView
              parent={deeper}
              allLabel={allLabel}
              onNavigate={handleNavigate}
            >
              <ul>
                {(deeper.list ?? []).map((child, index) => (
                  <Row
                    key={child.link}
                    item={child}
                    block="menu_sub"
                    position={index + 1}
                    onNavigate={handleNavigate}
                    onOpen={(next) => show([...path, next.link])}
                    openLabel={openLabel(child)}
                  />
                ))}
              </ul>
            </SubView>
          )}
        </nav>
      </div>
    </div>
  );
});

export { Sidebar, SidebarPanel };
