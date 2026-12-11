import { NO_PROMO_CATEGORIES } from "@/utils/catalog/categories";

const calculeteAmountWithDiscount = (price: number, discount: number) => {
  const priceWithDiscount = discount
    ? Math.floor(price - price * (discount / 100))
    : price;
  return priceWithDiscount;
};

const cartLineDiscount = (attributes: any, promocode: any): number => {
  const category = attributes?.category?.data?.attributes?.name;
  if ((NO_PROMO_CATEGORIES as readonly string[]).includes(category)) return 0;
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
    if (
      !quantity ||
      (NO_PROMO_CATEGORIES as readonly string[]).includes(category)
    )
      return sum;
    return sum + Math.floor(attributes.price * quantity);
  }, 0);

export {
  calculeteAmountWithDiscount,
  cartLineDiscount,
  promocodeEligibleAmount
};
