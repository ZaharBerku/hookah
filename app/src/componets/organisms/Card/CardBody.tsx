import { Typography } from "@/componets/atoms/Typography";
import { Price } from "@/componets/molecules/Price";
import { useTranslations } from "next-intl";
import { FC } from "react";

import { CardType } from "./index";

interface CardPropsBody extends Pick<CardType, "discount" | "price" | "name"> {
  weight?: number;
}

const PackWeight = ({ size }: { size: number }) => {
  const t = useTranslations("Weight");
  return (
    <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap text-sm font-medium text-primary-text">
      <span aria-hidden="true">·</span>
      <span>{t("option", { size })}</span>
    </span>
  );
};

const CardBody: FC<CardPropsBody> = ({ name, discount, price, weight }) => {
  return (
    <div className="w-full flex flex-col gap-2 md:gap-4 flex-1 justify-between">
      <Typography
        className="line-clamp-1 max-w-60 w-full text-start"
        tag="h3"
        variant="h5"
        text={name}
      />
      <Price discount={discount} price={price}>
        {weight !== undefined && <PackWeight size={weight} />}
      </Price>
    </div>
  );
};

export { CardBody };
