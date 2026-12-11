import { NO_PROMO_CATEGORIES } from "@/utils/catalog/categories";

const calculeteAmountWithDiscount = (price: number, discount: number) => {
  const priceWithDiscount = discount
    ? Math.floor(price - price * (discount / 100))
    : price;
  return priceWithDiscount;
};

const isNoPromoCategory = (category: unknown) =>
  (NO_PROMO_CATEGORIES as readonly string[]).includes(category as string);

const effectiveDiscount = (
  product:
    | {
        discount?: number | string | null;
        category?: { data?: { attributes?: { name?: string } } | null } | null;
      }
    | null
    | undefined,
  categoryName?: string
): number => {
  const category = categoryName ?? product?.category?.data?.attributes?.name;
  if (isNoPromoCategory(category)) return 0;
  return Number(product?.discount) || 0;
};

const cartLineDiscount = (attributes: any, promocode: any): number => {
  const category = attributes?.category?.data?.attributes?.name;
  if (isNoPromoCategory(category)) return 0;
  const promocodeCategories = promocode?.categories?.data?.map(
    (item: any) => item.attributes.name
  );
  return promocodeCategories?.includes(category)
    ? promocode?.discount || 0
    : attributes?.discount;
};

const promocodeEligibleAmount = (
  lines: any[],
  selected: Record<string, { quantity?: number }>
): number =>
  lines.reduce((sum, { attributes }) => {
    const category = attributes?.category?.data?.attributes?.name;
    const quantity = selected[attributes?.compositeId]?.quantity;
    if (!quantity || isNoPromoCategory(category)) return sum;
    return sum + Math.floor(attributes.price * quantity);
  }, 0);

export {
  calculeteAmountWithDiscount,
  cartLineDiscount,
  effectiveDiscount,
  promocodeEligibleAmount
};
