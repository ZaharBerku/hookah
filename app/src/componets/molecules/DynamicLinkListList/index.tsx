"use client";

import clsx from "clsx";
import { ComponentProps, FC } from "react";

import { tileSlug, withoutUnbrandedTiles } from "@/utils/catalog/unbranded";
import { cmsImageUrl } from "@/utils/helpers/cmsImage";
import { Link } from "@/utils/navigation";
import { CategoryType } from "@/utils/types";

import { BrandSkeleton } from "./BrandSkeleton";

interface BrandProps extends ComponentProps<"input"> {
  label: string;
  avatar?: string;
  slug: string;
  category: CategoryType;
}

interface DynamicLinkListListProps {
  list: any;
  category: CategoryType;
  type?: string;
}

const Brand: FC<BrandProps> = ({ label, avatar, slug, category, type }) => {
  return (
    <Link
      href={type ? `/${category}/${type}/${slug}` : `/${category}/${slug}`}
      className={clsx(
        "flex justify-start border-r-2 border-r-light-dark-accent w-auto active:bg-gray-200 md:hover:bg-gray-200 items-center text-sm md:text-base font-normal text-black cursor-pointer gap-2 px-2 md:px-5 py-2 border border-white border-opacity-20"
      )}
    >
      {avatar && (
        <span className="h-8 min-w-8 md:h-15 md:min-w-15 relative">
          <img
            loading="lazy"
            decoding="async"
            className="absolute inset-0 h-full w-full object-contain"
            src={avatar}
            alt={label}
            aria-hidden="true"
          />
        </span>
      )}
      {label}
    </Link>
  );
};

const DynamicLinkListList: FC<DynamicLinkListListProps> = ({
  list,
  type,
  category
}) => {
  const tiles = list ? withoutUnbrandedTiles(list) : null;
  if (tiles && !tiles.length) return null;
  return (
    <div className="p-2">
      <div className="bg-white shadow-3xl shadow-card-shadow-color rounded-3xl overflow-hidden -mr-1">
        <menu
          className={clsx(
            "grid grid-flow-col auto-cols-[minmax(9rem,max-content)] overflow-x-auto scrollbar-hide md:grid-flow-row md:grid-rows-none md:auto-cols-auto md:grid-cols-auto-fill md:overflow-visible",
            (!tiles || tiles.length > 4) && "grid-rows-2"
          )}
        >
          {tiles
            ? tiles.map((item: any) => {
                const slug = tileSlug(item);
                return (
                  <Brand
                    label={item.attributes.name}
                    avatar={cmsImageUrl(
                      item.attributes?.logo?.data?.attributes,
                      180
                    )}
                    key={item.id}
                    category={category}
                    slug={slug}
                    type={type}
                  />
                );
              })
            : Array.from({ length: 5 }).map((_, index) => (
                <BrandSkeleton key={index} />
              ))}
        </menu>
      </div>
    </div>
  );
};

export { DynamicLinkListList };
