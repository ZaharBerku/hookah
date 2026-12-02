import clsx from "clsx";
import { useTranslations } from "next-intl";
import { FC, useId } from "react";

import type { WeightOption } from "@/utils/catalog/tobaccoWeight";
import { Link } from "@/utils/navigation";

interface WeightsProps {
  options: WeightOption[];
}

const Weights: FC<WeightsProps> = ({ options }) => {
  const t = useTranslations("Weight");
  const labelId = useId();

  if (options.length < 2) {
    return null;
  }

  return (
    <div className="flex flex-col gap-3">
      <span id={labelId} className="font-bold text-lg text-black">
        {t("label")}
      </span>
      <ul aria-labelledby={labelId} className="flex flex-wrap gap-2">
        {options.map(({ compositeId, size, href, inStock, isCurrent }) => (
          <li key={compositeId}>
            <Link
              prefetch={false}
              href={href}
              aria-current={isCurrent ? "page" : undefined}
              className={clsx(
                "inline-flex items-center justify-center min-h-11 min-w-15 px-4 rounded-full border text-sm md:text-base transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-text",
                isCurrent
                  ? "bg-black border-black text-white font-bold"
                  : "bg-white md:hover:border-black",
                !isCurrent &&
                  (inStock
                    ? "border-primary-base text-black"
                    : "border-dashed border-primary-base text-muted")
              )}
            >
              <span className={clsx({ "line-through": !inStock })}>
                {t("option", { size })}
              </span>
              {!inStock && <span className="sr-only">, {t("outOfStock")}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
};

export { Weights };
