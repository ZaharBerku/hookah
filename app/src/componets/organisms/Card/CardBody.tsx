import { Typography } from "@/componets/atoms/Typography";
import { Price } from "@/componets/molecules/Price";
import { FC } from "react";

import { CardType } from "./index";

interface CardPropsBody extends Pick<CardType, "discount" | "price" | "name"> {
  weight?: number;
}

const CardBody: FC<CardPropsBody> = ({ name, discount, price, weight }) => {
  return (
    <div className="w-full flex flex-col gap-2 md:gap-4 flex-1 justify-between">
      <Typography
        className="line-clamp-1 max-w-60 w-full text-start"
        tag="h3"
        variant="h5"
        text={name}
      />
      <Price discount={discount} price={price} weight={weight} />
    </div>
  );
};

export { CardBody };
