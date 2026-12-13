import { Typography } from "@/componets/atoms/Typography";
import { Price } from "@/componets/molecules/Price";
import { FC, ReactNode } from "react";

import { CardType } from "./index";

interface CardPropsBody extends Pick<CardType, "discount" | "price" | "name"> {
  weight?: number;
  line?: ReactNode;
}

const CardBody: FC<CardPropsBody> = ({
  name,
  discount,
  price,
  weight,
  line
}) => {
  return (
    <div className="w-full flex flex-col gap-2 md:gap-4 flex-1 justify-between view-list:gap-1 view-list:self-end">
      <Typography
        className="line-clamp-2 min-h-10 max-w-60 w-full text-start view-list:min-h-0 view-list:max-w-none"
        tag="h3"
        variant="h5"
        text={name}
      />
      <Price discount={discount} price={price} weight={weight} line={line} />
    </div>
  );
};

export { CardBody };
