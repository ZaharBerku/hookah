"use client";

import { Icon } from "@/componets/atoms";
import clsx from "clsx";
import { observer } from "mobx-react-lite";
import { useTranslations } from "next-intl";
import { ReactNode, useEffect, useState } from "react";

import { useStores } from "@/hooks";
import { usePublicPathname } from "@/hooks/usePublicPathname";
import {
  openCatalogMenu,
  openSearchSheet,
  showsBottomNav
} from "@/lib/mobileUi";
import { CATALOG_CATEGORIES } from "@/utils/catalog/categories";
import { Link } from "@/utils/navigation";

const itemClass = (active = false) =>
  clsx(
    "flex min-h-[56px] flex-1 flex-col items-center justify-center gap-1 text-xs font-bold focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-text",
    active ? "text-primary-text" : "text-black"
  );

const Item = ({ icon, label }: { icon: ReactNode; label: string }) => (
  <>
    {icon}
    <span>{label}</span>
  </>
);

const Badge = ({ count }: { count: number }) => (
  <span
    aria-hidden="true"
    className="absolute -right-2.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary px-1 text-[11px] leading-none text-black"
  >
    {count > 99 ? "99+" : count}
  </span>
);

const BottomNav = observer(() => {
  const t = useTranslations("BottomNav");
  const pathname = usePublicPathname();
  const { cart, favorites } = useStores();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  if (!showsBottomNav(pathname)) return null;

  const section = pathname.split("/")[2] ?? "";
  const home = !section;
  const inCart = section === "cart";
  const inFavorites = section === "favorites";
  const inCatalog = (CATALOG_CATEGORIES as readonly string[]).includes(section);
  const count = mounted ? cart.totalProductsQuantity : 0;
  const liked = mounted ? favorites.count : 0;

  return (
    <>
      <div
        aria-hidden="true"
        className="h-[calc(57px+env(safe-area-inset-bottom))] md:hidden"
      />
      <nav
        aria-label={t("label")}
        className="fixed inset-x-0 bottom-0 z-40 flex border-t border-black border-opacity-10 bg-white pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <Link
          href="/"
          aria-current={home ? "page" : undefined}
          className={itemClass(home)}
        >
          <Item
            icon={<Icon type="HomeIcon" className="h-6 w-6 fill-current" />}
            label={t("home")}
          />
        </Link>
        <button
          type="button"
          onClick={() => openCatalogMenu("bottom_nav")}
          aria-haspopup="dialog"
          className={itemClass(inCatalog)}
        >
          <Item
            icon={
              <Icon
                type="DarhboardIcon"
                className="h-6 w-6 [&_*]:stroke-current"
              />
            }
            label={t("catalog")}
          />
        </button>
        <button
          type="button"
          onClick={openSearchSheet}
          aria-haspopup="dialog"
          className={itemClass()}
        >
          <Item
            icon={<Icon type="SearchIcon" className="h-6 w-6 fill-current" />}
            label={t("search")}
          />
        </button>
        <Link
          href="/favorites"
          prefetch={false}
          aria-current={inFavorites ? "page" : undefined}
          aria-label={
            liked ? t("favoritesWithCount", { count: liked }) : t("favorites")
          }
          className={itemClass(inFavorites)}
        >
          <Item
            icon={
              <span className="relative">
                <Icon
                  type="LikeIcon"
                  className="h-6 w-6 [&_path]:stroke-current"
                />
                {liked > 0 && <Badge count={liked} />}
              </span>
            }
            label={t("favorites")}
          />
        </Link>
        <Link
          href="/cart"
          aria-current={inCart ? "page" : undefined}
          aria-label={count ? t("cartWithCount", { count }) : t("cart")}
          className={clsx(itemClass(inCart), "relative")}
        >
          <Item
            icon={
              <span className="relative">
                <Icon type="CartIcon" className="h-6 w-6 fill-current" />
                {count > 0 && <Badge count={count} />}
              </span>
            }
            label={t("cart")}
          />
        </Link>
      </nav>
    </>
  );
});

export { BottomNav };
