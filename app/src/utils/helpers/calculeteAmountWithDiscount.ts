const calculeteAmountWithDiscount = (price: number, discount: number) => {
  const priceWithDiscount = discount
    ? Math.floor(price - price * (discount / 100))
    : price;
  return priceWithDiscount;
};

const effectiveDiscount = (
  product: { discount?: number | string | null } | null | undefined
): number => Number(product?.discount) || 0;

const cartLineDiscount = (attributes: any, promocode: any): number => {
  const category = attributes?.category?.data?.attributes?.name;
  const promocodeCategories = promocode?.categories?.data?.map(
    (item: any) => item.attributes.name
  );
  return promocodeCategories?.includes(category)
    ? promocode?.discount || 0
    : effectiveDiscount(attributes);
};

const promocodeEligibleAmount = (
  lines: any[],
  selected: Record<string, { quantity?: number }>
): number =>
  lines.reduce((sum, { attributes }) => {
    const quantity = selected[attributes?.compositeId]?.quantity;
    if (!quantity) return sum;
    return sum + Math.floor(attributes.price * quantity);
  }, 0);

export {
  calculeteAmountWithDiscount,
  cartLineDiscount,
  effectiveDiscount,
  promocodeEligibleAmount
};
