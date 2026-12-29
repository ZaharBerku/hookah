import { Typography } from "@/componets/atoms/Typography";
import { Colors } from "@/componets/molecules/Colors";
import { DeliveryInfo } from "@/componets/molecules/DeliveryInfo";
import { Price } from "@/componets/molecules/Price";
import { ProductAvailability } from "@/componets/molecules/ProductAvailability";
import { RatingSummary } from "@/componets/molecules/RatingSummary";
import { ReviewFormLink } from "@/componets/molecules/ReviewFormLink";
import { Weights } from "@/componets/molecules/Weights";
import { ProductActions } from "@/componets/organisms/ProductActions";
import { RangesTaste } from "@/componets/organisms/RangesTaste";
import { DocumentNode } from "@apollo/client";
import { FC, ReactNode } from "react";

import { hasReviewForm } from "@/utils/catalog/reviews";
import type { WeightOption } from "@/utils/catalog/tobaccoWeight";
import { isInStock } from "@/utils/helpers";
import { effectiveDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";
import { isNonReturnableAccessory } from "@/utils/seo/storePolicies";

interface ProductOverviewProps {
  data: any;
  id: string;
  query?: DocumentNode;
  weightOptions?: WeightOption[];
  note?: ReactNode;
}

const ProductOverview: FC<ProductOverviewProps> = ({
  data,
  id,
  query,
  weightOptions,
  note
}) => {
  const {
    name,
    numberOf,
    odId,
    likes,
    price,
    product,
    compositeId,
    productOdId,
    additionalInfo
  } = data;

  const tastes = product?.at(0)?.tobacco?.data?.attributes?.tasteChart;
  return (
    <div className="flex flex-col flex-[70%] md:flex-[60%] gap-6">
      <div className="flex flex-col w-full gap-4 pb-6 border-b border-b-black border-opacity-10">
        <Typography
          tag="h1"
          className="!text-base-xl select-none"
          text={name}
        />
        {hasReviewForm(data) ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <ProductAvailability available={isInStock(numberOf)} />
            <RatingSummary reviews={data.reviews} />
            <ReviewFormLink />
          </div>
        ) : (
          <ProductAvailability available={isInStock(numberOf)} />
        )}
        {productOdId && additionalInfo && query && (
          <Colors
            productOdId={productOdId}
            compositeId={compositeId}
            query={query}
          />
        )}
        {weightOptions && <Weights options={weightOptions} />}
        {tastes && <RangesTaste taste={Object.entries(tastes)} />}
      </div>
      <Price price={price} discount={effectiveDiscount(data)} />
      {note}
      <DeliveryInfo
        adultsOnly={data.category?.data?.attributes?.name === "pod"}
        returnsOnlyDefective={isNonReturnableAccessory(data)}
      />
      <ProductActions
        data={data}
        id={id}
        odId={odId}
        likes={likes}
        numberOf={numberOf}
      />
    </div>
  );
};

export { ProductOverview };
