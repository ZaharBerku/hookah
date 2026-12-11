import { colorClasses } from "@/componets/atoms/Button/index.constants";
import { Typography } from "@/componets/atoms/Typography";
import { ProductSection } from "@/componets/organisms/ProductSection";
import clsx from "clsx";
import { FC } from "react";

import Link from "@/utils/navigation/link";

interface LandingSelectionProps {
  label: string;
  subtitle?: string;
  text?: string;
  products: unknown[];
  all: { href: string; label: string };
}

const LandingSelection: FC<LandingSelectionProps> = ({
  label,
  subtitle,
  text,
  products,
  all
}) => (
  <section
    data-landing-selection=""
    className="relative flex flex-col gap-4 w-full"
  >
    <Typography
      className="text-xl text-black font-bold select-none"
      tag="h1"
      variant="h2"
      text={label}
    />
    {subtitle ? (
      <p className="text-black text-opacity-70 text-sm font-normal">
        {subtitle}
      </p>
    ) : null}
    {text ? (
      <p className="text-black text-opacity-70 text-sm font-normal">{text}</p>
    ) : null}
    <ProductSection data={products} />
    <Link
      href={all.href}
      data-landing-all=""
      className={clsx(
        "flex items-center justify-center self-center w-full md:max-w-74 h-12 mt-4 md:mt-8 rounded-lg box-border font-normal text-3xs md:leading-4.5",
        colorClasses.second
      )}
    >
      {all.label}
    </Link>
  </section>
);

export { LandingSelection };
