const calculeteAmountWithDiscount = (price: number, discount: number) => {
  const priceWithDiscount = discount
    ? Math.floor(price - price * (discount / 100))
    : price;
  return priceWithDiscount;
};

/** A promocode replaces the product discount on the categories it covers. */
const cartLineDiscount = (attributes: any, promocode: any): number => {
  const category = attributes?.category?.data?.attributes?.name;
  const promocodeCategories = promocode?.categories?.data?.map(
    (item: any) => item.attributes.name
  );
  return promocodeCategories?.includes(category)
    ? promocode?.discount || 0
    : attributes?.discount;
};

export { calculeteAmountWithDiscount, cartLineDiscount };
