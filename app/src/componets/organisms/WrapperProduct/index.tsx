"use client";

import { DescriptionProduct } from "@/componets/atoms";
import {
  ProductActionsStickyBar,
  ProductDetailsSection,
  ProductReviews,
  WrapperInfoProduct
} from "@/componets/organisms";
import { useTranslations } from "next-intl";
import { FC, PropsWithChildren, ReactNode, useEffect, useRef } from "react";

import { trackProductView } from "@/lib/cartAnalytics";
import { hasReviewForm } from "@/utils/catalog/reviews";

interface WrapperProductProps extends PropsWithChildren {
  compatibleParts?: ReactNode;
  data: any;
  loading?: boolean;
}

const WrapperProduct: FC<WrapperProductProps> = ({
  data,
  children,
  compatibleParts
}) => {
  const { attributes, id } = data || {};
  const t = useTranslations("Product");
  const viewed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (viewed.current === attributes?.compositeId) return;
    viewed.current = attributes?.compositeId;
    trackProductView(attributes);
  }, [attributes]);
  const description = (
    <WrapperInfoProduct label={t("description")}>
      <DescriptionProduct
        descriptions={attributes.descriptions}
        descriptionHtml={attributes.descriptionHtml}
      />
    </WrapperInfoProduct>
  );
  return (
    <div className="flex flex-col gap-16">
      {children}
      <div>
        {attributes?.details && (
          <WrapperInfoProduct label={t("details")}>
            <ProductDetailsSection
              name={attributes?.name}
              details={attributes?.details}
            />
          </WrapperInfoProduct>
        )}
        {compatibleParts}
        {hasReviewForm(attributes) ? (
          <ProductReviews
            key={attributes.compositeId}
            odId={Number(attributes.odId)}
            initial={attributes.reviews}
          >
            {({ list, form }) => (
              <>
                {list}
                {description}
                {form}
              </>
            )}
          </ProductReviews>
        ) : (
          description
        )}
      </div>
      <ProductActionsStickyBar
        id={id}
        odId={attributes.odId}
        likes={attributes.likes}
        data={attributes}
        numberOf={attributes.numberOf}
      />
    </div>
  );
};

export { WrapperProduct };
