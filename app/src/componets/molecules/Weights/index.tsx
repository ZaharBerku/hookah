"use client";

import clsx from "clsx";
import { useTranslations } from "next-intl";
import { FC, useEffect, useId, useRef, useState } from "react";

import type { WeightOption } from "@/utils/catalog/tobaccoWeight";
import { Link } from "@/utils/navigation";

interface WeightsProps {
  options: WeightOption[];
}

const chip =
  "inline-flex min-h-11 min-w-15 items-center justify-center rounded-full border px-4 text-sm md:text-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-text";

const Weights: FC<WeightsProps> = ({ options }) => {
  const t = useTranslations("Weight");
  const labelId = useId();
  const list = useRef<HTMLUListElement>(null);
  const [openSize, setOpenSize] = useState<number | null>(null);

  useEffect(() => {
    if (openSize === null) return;
    const dismissOutside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !list.current?.contains(event.target)
      ) {
        setOpenSize(null);
      }
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenSize(null);
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [openSize]);

  if (!options.length) return null;

  return (
    <div className="flex flex-col gap-3">
      <span id={labelId} className="font-bold text-lg text-black">
        {t("label")}
      </span>
      <ul
        ref={list}
        aria-labelledby={labelId}
        className="relative flex flex-wrap gap-2"
      >
        {options.map(({ size, href, inStock, isCurrent }) => {
          const label = t("option", { size });
          const current = isCurrent || undefined;
          const tooltipId = `${labelId}-${size}`;
          if (!inStock) {
            return (
              <li
                key={size}
                onPointerEnter={(event) => {
                  if (event.pointerType === "mouse") setOpenSize(size);
                }}
                onPointerLeave={(event) => {
                  if (
                    event.pointerType === "mouse" &&
                    !event.currentTarget.contains(document.activeElement)
                  ) {
                    setOpenSize(null);
                  }
                }}
              >
                <button
                  type="button"
                  aria-disabled="true"
                  aria-current={current}
                  aria-describedby={tooltipId}
                  className={clsx(
                    chip,
                    "cursor-not-allowed border-dashed text-muted line-through",
                    isCurrent ? "border-black font-bold" : "border-primary-base"
                  )}
                  onFocus={() => setOpenSize(size)}
                  onBlur={() => setOpenSize(null)}
                  onClick={() => setOpenSize(size)}
                >
                  {label}
                </button>
                <span
                  id={tooltipId}
                  role="tooltip"
                  hidden={openSize !== size}
                  className="absolute left-0 top-full z-20 max-w-full pt-1"
                >
                  <span className="block rounded-lg bg-black px-3 py-2 text-sm text-white">
                    {label} —{" "}
                    {t(inStock === false ? "outOfStock" : "unconfirmed")}
                  </span>
                </span>
              </li>
            );
          }
          return (
            <li key={size}>
              {href ? (
                <Link
                  prefetch={false}
                  href={href}
                  aria-current={current}
                  className={clsx(
                    chip,
                    isCurrent
                      ? "border-black bg-black font-bold text-white"
                      : "border-primary-base bg-white text-black md:hover:border-black"
                  )}
                >
                  {label}
                </Link>
              ) : (
                <span
                  aria-current={current}
                  className={
                    options.length > 1
                      ? clsx(chip, "border-black bg-black font-bold text-white")
                      : undefined
                  }
                >
                  {label}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export { Weights };
