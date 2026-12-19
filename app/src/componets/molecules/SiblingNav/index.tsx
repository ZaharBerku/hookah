"use client";

import clsx from "clsx";
import { useLocale, useTranslations } from "next-intl";
import type { FC } from "react";

import { siblingRow } from "@/lib/catalogNav";
import { trackCategoryNavClick } from "@/lib/storefrontAnalytics";
import { Link } from "@/utils/navigation";
import type { NavListType } from "@/utils/types";

interface SiblingNavProps {
  category: string;
  current: string;
  className?: string;
}

const chipClass = (active: boolean) =>
  clsx(
    "flex min-h-[40px] snap-start items-center whitespace-nowrap rounded-full border px-4 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-text",
    active
      ? "border-black bg-black text-white"
      : "border-secondary bg-white text-black md:hover:border-black"
  );

const SiblingNav: FC<SiblingNavProps> = ({ category, current, className }) => {
  const t = useTranslations();
  const tCatalog = useTranslations("Nav.catalog");
  const locale = useLocale();
  const row = siblingRow(t.raw("Nav.menu") as NavListType[], category, current);
  if (!row) return null;
  const chips = [
    { link: row.section.link, name: tCatalog(`siblingAll.${category}`) },
    ...row.items
  ];
  const currentLink = `/${category}/${current}`;

  return (
    <nav aria-label={tCatalog("siblings")} className={className}>
      <ul className="-mx-4 flex snap-x scroll-px-4 gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] md:mx-0 md:flex-wrap md:overflow-visible md:px-0 [&::-webkit-scrollbar]:hidden">
        {chips.map(({ link, name }, index) => {
          const active = link === currentLink;
          return (
            <li key={link} className="shrink-0">
              <Link
                href={link}
                aria-current={active ? "page" : undefined}
                onClick={() =>
                  trackCategoryNavClick("sibling_row", link, index + 1, locale)
                }
                className={chipClass(active)}
              >
                {name}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
};

export { SiblingNav };
