import { colorClasses } from "@/componets/atoms/Button/index.constants";
import { Typography } from "@/componets/atoms/Typography";
import { ProductSection } from "@/componets/organisms/ProductSection";
import clsx from "clsx";
import { FC } from "react";

import Link from "@/utils/navigation/link";

interface LandingGroup {
  title: string;
  note: string;
  products: unknown[];
}

interface LandingSelectionProps {
  label: string;
  products: unknown[];
  groups?: LandingGroup[];
  all: { href: string; label: string };
}

const LandingSelection: FC<LandingSelectionProps> = ({
  label,
  products,
  groups = [],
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
    <ProductSection data={products} />
    {groups
      .filter((group) => group.products.length)
      .map(({ title, note, products: groupProducts }) => (
        <div
          key={title}
          data-landing-group=""
          className="flex flex-col gap-4 mt-8"
        >
          <Typography
            className="text-lg text-black font-bold select-none"
            tag="h2"
            variant="h3"
            text={title}
          />
          <p className="text-black text-opacity-70 text-sm font-normal">
            {note}
          </p>
          <ProductSection data={groupProducts} />
        </div>
      ))}
    <Link
      href={all.href}
      data-landing-all=""
      className={clsx(
        "flex items-center justify-center self-center w-full md:max-w-74 h-12 mt-4 md:mt-8 rounded-2sm box-border font-normal text-3xs md:leading-4.5",
        colorClasses.second
      )}
    >
      {all.label}
    </Link>
  </section>
);

export { LandingSelection };
