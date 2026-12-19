"use client";

import { Icon } from "@/componets/atoms/Icon";
import clsx from "clsx";
import { useLocale, useTranslations } from "next-intl";
import type { FC } from "react";

import { HOME_TILES, findNavItem } from "@/lib/catalogNav";
import { openCatalog } from "@/lib/mobileUi";
import { trackCategoryNavClick } from "@/lib/storefrontAnalytics";
import { Link } from "@/utils/navigation";
import type { NavListType } from "@/utils/types";

import { CategoryIcon } from "../CategoryIcon";

interface CategoryTilesProps {
  className?: string;
}

const focusRing =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-text";

const CategoryTiles: FC<CategoryTilesProps> = ({ className }) => {
  const t = useTranslations();
  const tCatalog = useTranslations("Nav.catalog");
  const locale = useLocale();
  const menu: NavListType[] = t.raw("Nav.menu");
  const tiles = HOME_TILES.map((link) => ({
    link,
    name:
      link === "/new-products"
        ? tCatalog("new")
        : findNavItem(menu, link)?.name ?? ""
  })).filter(({ name }) => name);

  return (
    <section className={clsx("flex flex-col gap-4", className)}>
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-xl font-bold text-black md:text-2xl">
          {tCatalog("title")}
        </h2>
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => openCatalog("home_all_catalog")}
          className={clsx(
            "flex min-h-[44px] items-center gap-1 rounded-sm text-sm font-medium text-primary-text md:hover:text-primary",
            focusRing
          )}
        >
          {tCatalog("all")}
          <Icon
            type="ChevronRightIcon"
            className="h-4 w-4 stroke-current stroke-2"
          />
        </button>
      </div>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:gap-4 lg:grid-cols-4 xl:grid-cols-7">
        {tiles.map(({ link, name }, index) => (
          <li
            key={link}
            className={clsx(
              index === tiles.length - 1 &&
                tiles.length % 2 === 1 &&
                "max-sm:col-span-2"
            )}
          >
            <Link
              href={link}
              onClick={() =>
                trackCategoryNavClick("home_tiles", link, index + 1, locale)
              }
              className={clsx(
                "flex h-full min-h-[116px] flex-col justify-between rounded-2xl bg-custom-accent-base p-3 text-[15px] font-bold leading-5 text-black md:min-h-[140px] md:p-4 md:text-base md:hover:bg-light",
                focusRing
              )}
            >
              <span className="break-words">{name}</span>
              <CategoryIcon
                link={link}
                size={84}
                className="-mt-2 h-[70px] w-[70px] self-end object-contain md:h-[84px] md:w-[84px]"
              />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
};

export { CategoryTiles };
