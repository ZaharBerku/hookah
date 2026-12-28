"use client";

import type { FC } from "react";

import {
  BUNDLED_CATEGORY_ICONS,
  NEW_PRODUCTS_ICON,
  SIDEBAR_ONLY_ICONS,
  TYPE_ICONS,
  isTextOnly,
  sectionKey
} from "@/lib/catalogNav";
import {
  type CategoryLogos,
  useCategoryLogos
} from "@/lib/categoryLogosContext";

export const categoryIconSrc = (link: string, logos: CategoryLogos = {}) => {
  if (isTextOnly(link)) return undefined;
  if (link === "/new-products") return NEW_PRODUCTS_ICON;
  if (TYPE_ICONS[link]) return TYPE_ICONS[link];
  const section = sectionKey(link);
  if (link !== `/${section}`) return undefined;
  return logos[section] || BUNDLED_CATEGORY_ICONS[section];
};

interface CategoryIconProps {
  link: string;
  size: number;
  sidebar?: boolean;
  className?: string;
}

const CategoryIcon: FC<CategoryIconProps> = ({
  link,
  size,
  sidebar,
  className
}) => {
  const logos = useCategoryLogos();
  const src =
    (sidebar && SIDEBAR_ONLY_ICONS[link]) || categoryIconSrc(link, logos);
  if (!src) return null;
  return (
    <img
      src={src}
      width={size}
      height={size}
      alt=""
      loading="lazy"
      decoding="async"
      className={className}
    />
  );
};

export { CategoryIcon };
