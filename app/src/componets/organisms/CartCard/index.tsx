"use client";

import { Typography, Button, Icon } from "@/componets/atoms";
import { Counter } from "@/componets/molecules";
import { useTranslations } from "next-intl";
import { FC, ReactNode } from "react";

import { useStores } from "@/hooks";
import type { CustomerLine } from "@/lib/customerQuote";
import { formatKop } from "@/lib/formatKop";
import type { PromoLine } from "@/lib/promoQuote";
import type { AddSurface } from "@/lib/storefrontAnalytics";
import { calculeteAmountWithDiscount } from "@/utils/helpers";
import { type CmsImage, cmsImageSources } from "@/utils/helpers/cmsImage";
import { PRODUCT_IMAGE_PLACEHOLDER } from "@/utils/helpers/productImage";
import { IMAGE_SIZES } from "@/utils/imageSizes";
import { Link } from "@/utils/navigation";

import { LineTerms } from "../OrderAmount/LineTerms";

interface CartCardProps {
  compositeId: string;
  image: { cmsImage?: CmsImage; alt?: string };
  name: string;
  discount: number;
  price: number;
  line?: PromoLine | CustomerLine;
  hidePrice?: boolean;
  quantity: number;
  availabilityQuantity: number;
  href?: string;
  addSurface: AddSurface;
}

const MaybeLink: FC<{ href?: string; children: ReactNode }> = ({
  href,
  children
}) =>
  href ? (
    <Link prefetch={false} href={href}>
      {children}
    </Link>
  ) : (
    <>{children}</>
  );

const CartCard: FC<CartCardProps> = ({
  compositeId,
  image,
  name,
  price,
  line,
  hidePrice,
  discount,
  quantity,
  availabilityQuantity,
  href,
  addSurface
}) => {
  const priceWithDiscount = calculeteAmountWithDiscount(price, discount);
  const sources = image.cmsImage ? cmsImageSources(image.cmsImage) : null;
  const { cart } = useStores();
  const t = useTranslations("A11y");
  const tAmount = useTranslations("OrderAmount");

  const handleDelete = () => cart.openRemoveModal(compositeId);

  return (
    <article className="ph-no-capture w-full py-6 flex gap-4">
      <MaybeLink href={href}>
        <div className="relative rounded-lg min-w-16 h-16 md:min-w-32 md:h-32 shadow-3xl shadow-card-shadow-color">
          <picture className="contents">
            {sources?.sources.map(({ type, srcSet }) => (
              <source
                key={type}
                type={type}
                srcSet={srcSet}
                sizes={IMAGE_SIZES.cartItem}
              />
            ))}
            <img
              loading="lazy"
              decoding="async"
              src={sources?.src || PRODUCT_IMAGE_PLACEHOLDER}
              srcSet={sources?.srcSet}
              sizes={sources?.srcSet ? IMAGE_SIZES.cartItem : undefined}
              alt={image?.alt || name}
              className="absolute inset-0 h-full w-full rounded-lg bg-white object-contain"
            />
          </picture>
        </div>
      </MaybeLink>
      <div className="flex flex-col w-full justify-between">
        <div className="flex items-center justify-between">
          <MaybeLink href={href}>
            <Typography
              className="line-clamp-2 text-start md:text-base"
              tag="h2"
              variant="h5"
              text={name}
            />
          </MaybeLink>

          <Button
            onClick={handleDelete}
            type="button"
            aria-label={t("removeFromCart", { name })}
            color="transparent"
          >
            <Icon type="BasketIcon" className="stroke-accent-content w-6 h-6" />
          </Button>
        </div>
        {line && "benefitLabel" in line && !hidePrice && (
          <LineTerms line={line} />
        )}
        {line && "status" in line && line.status === "fallback" && (
          <p className="pb-2 text-sm text-accent-content">
            {tAmount("fallback")}
          </p>
        )}
        <div className="w-full flex flex-wrap items-center justify-between gap-2">
          {hidePrice ? (
            <span />
          ) : line ? (
            <div className="flex flex-col">
              <span className="text-sm">
                {quantity} × ₴{formatKop(line.unitKop)}
              </span>
              <span className="text-xl font-bold">
                ₴{formatKop("lineKop" in line ? line.lineKop : line.totalKop)}
              </span>
            </div>
          ) : (
            <div className="flex flex-wrap gap-x-4">
              <span className="text-xl font-bold">₴{priceWithDiscount}</span>
              {Boolean(discount) && (
                <span className="text-lg font-bold text-muted line-through">
                  ₴{price}
                </span>
              )}
            </div>
          )}
          <Counter
            initialValue={quantity}
            compositeId={compositeId}
            availabilityQuantity={availabilityQuantity}
            addSurface={addSurface}
          />
        </div>
      </div>
    </article>
  );
};

export { CartCard };
