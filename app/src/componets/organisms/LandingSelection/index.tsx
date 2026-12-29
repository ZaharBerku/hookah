import { colorClasses } from "@/componets/atoms/Button/index.constants";
import { TextLinks } from "@/componets/atoms/TextLinks";
import { Typography } from "@/componets/atoms/Typography";
import { Head } from "@/componets/molecules/Head";
import { ListingIntro } from "@/componets/molecules/ListingIntro";
import { ProductSection } from "@/componets/organisms/ProductSection";
import clsx from "clsx";
import { FC } from "react";

import Link from "@/utils/navigation/link";
import { cityItemListJsonLd } from "@/utils/seo/itemListJsonLd";

interface LandingSelectionProps {
  label: string;
  heading?: string;
  intro?: string[];
  locale: "uk" | "ru";
  text?: string;
  products: unknown[];
  all: { href: string; label: string };
}

const LandingSelection: FC<LandingSelectionProps> = ({
  label,
  heading,
  intro = [],
  locale,
  text,
  products,
  all
}) => (
  <section
    data-landing-selection=""
    className="relative flex flex-col gap-4 w-full"
  >
    <Typography className="select-none" tag="h1" text={label} />
    {intro.map((paragraph, index) => {
      const className =
        "max-w-4xl text-black text-opacity-70 text-sm leading-relaxed";
      const content = <TextLinks text={paragraph} locale={locale} />;
      return index === 0 ? (
        <ListingIntro key={paragraph} intro={content} className={className} />
      ) : (
        <p key={paragraph} className={className}>
          {content}
        </p>
      );
    })}
    {heading ? (
      <Typography
        tag="h2"
        variant="h3"
        className="!text-base-lg"
        text={heading}
      />
    ) : null}
    {text ? (
      <p className="text-black text-opacity-70 text-sm font-normal">{text}</p>
    ) : null}
    <Head structuredData={cityItemListJsonLd(locale, products)} />
    <ProductSection data={products} cardHeading={heading ? "h3" : "h2"} />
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
