import { Stars, formatRating } from "@/componets/atoms/Stars";
import { Typography } from "@/componets/atoms/Typography";
import { Price } from "@/componets/molecules/Price";
import { useTranslations } from "next-intl";
import { FC, ReactNode } from "react";

import { CardType } from "./index";

interface CardPropsBody extends Pick<CardType, "discount" | "price" | "name"> {
  weight?: number;
  line?: ReactNode;
  rating?: CardRatingValue | null;
  heading?: CardHeading;
}

export type CardHeading = "h2" | "h3";

type CardRatingValue = { average: number; count: number };

const CardRating: FC<CardRatingValue> = ({ average, count }) => {
  const t = useTranslations("Reviews");
  return (
    <p className="flex items-center gap-1.5 text-xs text-muted">
      <Stars value={average} size={13} />
      <span className="sr-only">{t("rating")} </span>
      {formatRating(average)}
      <span aria-hidden="true">({count})</span>
      <span className="sr-only">{t("count", { count })}</span>
    </p>
  );
};

const CardBody: FC<CardPropsBody> = ({
  name,
  discount,
  price,
  weight,
  line,
  rating,
  heading = "h3"
}) => {
  return (
    <div className="w-full flex flex-col gap-2 md:gap-4 flex-1 justify-between view-list:gap-1 view-list:self-end">
      <Typography
        className="line-clamp-2 min-h-10 max-w-60 w-full text-start view-list:min-h-0 view-list:max-w-none"
        tag={heading}
        variant="h5"
        text={name}
      />
      {rating && <CardRating {...rating} />}
      <Price discount={discount} price={price} weight={weight} line={line} />
    </div>
  );
};

export { CardBody };
