"use client";

import { BrandSkeleton } from "@/componets/molecules/DynamicLinkListList/BrandSkeleton";
import clsx from "clsx";
import { Formik, useFormikContext } from "formik";
import Image, { type StaticImageData } from "next/image";
import { FC, useEffect } from "react";

import { useGetAllSearchParams, useURLParams } from "@/hooks";
import type { Subtype } from "@/lib/subtypes";
import { SUBTYPE_FILTER } from "@/utils/catalog/subtypes";

export interface FilterTabItem {
  label: string;
  value: string | number;
  name: string;
  url?: string | StaticImageData;
}

const FilterTab: FC<FilterTabItem> = ({ label, value, url, name }) => {
  const { updateURLParams } = useURLParams();
  const initialValues = useGetAllSearchParams();

  const { getFieldProps, setFieldValue, setValues } = useFormikContext();
  const field = getFieldProps(name);
  const handleClick = () => {
    const set = new Set(field.value || []);
    if (set.has(value)) {
      set.delete(value);
    } else {
      set.add(value);
    }
    const result = Array.from(set);
    updateURLParams(name, result.length ? result : undefined);
    setFieldValue(name, result.length ? result : undefined);
  };

  useEffect(() => {
    setValues(initialValues);
  }, [JSON.stringify(initialValues)]);

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-pressed={Boolean(field.value?.includes(value))}
      className={clsx(
        "flex justify-start flex-1 border-r-2 border-r-light-dark-accent w-auto lg:active:bg-gray-200 lg:hover:bg-gray-200 items-center text-sm md:text-base font-normal text-black cursor-pointer gap-2 px-2 md:px-5 py-2 border border-white border-opacity-20",
        {
          ["bg-gray-200"]: field.value?.includes(value),
          ["min-h-[3.125rem] md:min-h-[4.875rem]"]: !url
        }
      )}
    >
      {url && (
        <span className={"h-8 min-w-8 md:h-15 md:min-w-15 relative rounded-md"}>
          <Image
            fill
            loading="lazy"
            unoptimized
            sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
            className="object-contain rounded-md"
            src={url}
            alt=""
          />
        </span>
      )}
      {label}
    </button>
  );
};

const FilterTabs: FC<{ list?: FilterTabItem[] }> = ({ list }) => {
  const initialValues = useGetAllSearchParams();
  return (
    <Formik initialValues={initialValues} onSubmit={() => {}}>
      <div className="p-2">
        <div className="bg-white shadow-3xl shadow-card-shadow-color rounded-3xl overflow-hidden -mr-1">
          <menu className="flex">
            {list
              ? list.map((item) => <FilterTab key={item.value} {...item} />)
              : Array.from({ length: 5 }).map((_, index) => (
                  <BrandSkeleton key={index} />
                ))}
          </menu>
        </div>
      </div>
    </Formik>
  );
};

const SubtypeTabs: FC<{ subtypes: Subtype[] }> = ({ subtypes }) => (
  <FilterTabs
    list={subtypes.map(({ slug, name }) => ({
      label: name,
      value: slug,
      name: SUBTYPE_FILTER
    }))}
  />
);

export { FilterTabs, SubtypeTabs };
