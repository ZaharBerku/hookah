export const packWeightVariant = (size: unknown) => {
  const grams = Number(size);
  return Number.isFinite(grams) && grams > 0 ? `${grams}g` : undefined;
};

/** The product query has no per-pack weight, so the page passes the resolved one along. */
export const withPackWeightVariant = <
  Product extends { attributes?: object } | undefined
>(
  product: Product,
  weight: number | undefined
): Product => {
  const itemVariant = packWeightVariant(weight);
  return itemVariant && product?.attributes
    ? { ...product, attributes: { ...product.attributes, itemVariant } }
    : product;
};
