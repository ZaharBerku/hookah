import { TextLinks } from "@/componets/atoms/TextLinks";
import { Typography } from "@/componets/atoms/Typography";
import { FC } from "react";

import type { CityDeliveryBlock } from "@/utils/catalog/cityDelivery";

interface CityDeliveryProps {
  block: CityDeliveryBlock;
  sameCity?: string;
  locale: "uk" | "ru";
}

const CityDelivery: FC<CityDeliveryProps> = ({ block, sameCity, locale }) => (
  <section className="flex flex-col w-full max-w-4xl gap-4 mt-24 mx-auto">
    <Typography
      tag="h2"
      variant="h3"
      className="!text-base-lg"
      text={block.title}
    />
    <ul className="flex flex-col gap-2 pl-5 list-disc text-black text-opacity-70 text-sm font-normal leading-relaxed">
      {block.items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
    <p className="text-black text-opacity-60 text-xs font-normal leading-relaxed">
      <TextLinks text={block.note} locale={locale} />
    </p>
    {sameCity ? (
      <p className="text-black text-opacity-70 text-sm font-normal leading-relaxed">
        <TextLinks text={sameCity} locale={locale} />
      </p>
    ) : null}
  </section>
);

export { CityDelivery };
