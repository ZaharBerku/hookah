import { markDegradedRender } from "@/lib/degradedRender";
import { withReadDeadline } from "@/lib/withTimeout";
import { isInStock } from "@/utils/helpers/stock";
import { getProductHref } from "@/utils/seo/productPath";

type Size = number | string | null;

interface WeightRelation {
  data?: { attributes?: { size?: Size } | null } | null;
}

interface TobaccoComponent {
  weight?: WeightRelation | null;
  tobacco?: { data?: { documentId?: string | null } | null } | null;
}

export type ProductComponents = TobaccoComponent[] | null | undefined;

export interface WeightVariantAttributes {
  compositeId?: string;
  numberOf?: number | string | null;
  category?: { data?: { attributes?: { name?: string } } | null };
  brand?: { data?: { attributes?: { slug?: string } } | null };
  product?: ProductComponents;
}

export interface WeightOption {
  compositeId?: string;
  size: number;
  href?: string;
  inStock: boolean | undefined;
  isCurrent: boolean;
}

export const SWIPE_WEIGHTS = [50, 100, 250] as const;

const toGrams = (value: unknown) => {
  const size = Number(value);
  return Number.isFinite(size) && size > 0 ? size : undefined;
};

const findTobaccoComponent = (product: ProductComponents) =>
  product?.find(
    (component): component is TobaccoComponent =>
      typeof component === "object" &&
      component !== null &&
      ("weight" in component || "tobacco" in component)
  );

export const resolveTobaccoWeight = (product: ProductComponents) =>
  toGrams(findTobaccoComponent(product)?.weight?.data?.attributes?.size);

export const getCardPackWeight = (attributes: WeightVariantAttributes) =>
  attributes.category?.data?.attributes?.name === "tobacco"
    ? resolveTobaccoWeight(attributes.product)
    : undefined;

export const resolveTobaccoId = (product: ProductComponents) =>
  findTobaccoComponent(product)?.tobacco?.data?.documentId || undefined;

/** Products whose stock can change the weight options shown for the current one. */
export const weightSiblings = (
  variants: (WeightVariantAttributes | null | undefined)[] | null | undefined,
  currentCompositeId: string | undefined
) => {
  const current = variants?.find(
    (variant) => variant?.compositeId === currentCompositeId
  );
  const brand = current?.brand?.data?.attributes?.slug;
  if (!current || !brand) return [];
  const tobaccoId = resolveTobaccoId(current.product);
  return (variants ?? []).flatMap((variant) => {
    if (
      !variant?.compositeId ||
      variant.brand?.data?.attributes?.slug !== brand ||
      variant.category?.data?.attributes?.name !== "tobacco"
    )
      return [];
    const flavour = resolveTobaccoId(variant.product);
    return tobaccoId && flavour && flavour !== tobaccoId
      ? []
      : [variant.compositeId];
  });
};

export const buildWeightOptions = (
  variants: (WeightVariantAttributes | null | undefined)[] | null | undefined,
  currentCompositeId: string | undefined
): WeightOption[] => {
  if (!currentCompositeId) return [];
  const current = variants?.find(
    (variant) => variant?.compositeId === currentCompositeId
  );
  const brand = current?.brand?.data?.attributes?.slug;
  if (!brand || current?.category?.data?.attributes?.name !== "tobacco")
    return [];

  const tobaccoId = resolveTobaccoId(current.product);
  const currentSize = resolveTobaccoWeight(current.product);
  const sizes = new Set<number>(brand === "swipe" ? SWIPE_WEIGHTS : []);
  const bySize = new Map<
    number,
    { compositeId?: string; href?: string; inStock: boolean }
  >();
  const unconfirmed = new Set<number | undefined>();
  for (const variant of variants ?? []) {
    if (
      variant?.brand?.data?.attributes?.slug !== brand ||
      variant.category?.data?.attributes?.name !== "tobacco"
    )
      continue;
    const size = resolveTobaccoWeight(variant.product);
    if (brand !== "swipe" && size !== undefined) sizes.add(size);
    const flavour = resolveTobaccoId(variant.product);
    const isCurrentSku = variant.compositeId === currentCompositeId;
    if (!isCurrentSku && tobaccoId && flavour && flavour !== tobaccoId)
      continue;
    const inStock = isInStock(variant.numberOf);
    const href = getProductHref(variant);
    if (
      size === undefined ||
      !href ||
      (!isCurrentSku && (!tobaccoId || !flavour))
    ) {
      if (inStock) unconfirmed.add(size);
      continue;
    }
    const existing = bySize.get(size);
    if (
      !existing ||
      (inStock && !existing.inStock) ||
      (inStock === existing.inStock && isCurrentSku)
    ) {
      bySize.set(size, {
        compositeId: variant.compositeId,
        href: inStock && !isCurrentSku ? href : undefined,
        inStock
      });
    }
  }
  return Array.from(sizes)
    .sort((a, b) => a - b)
    .map((size) => {
      const pack = bySize.get(size);
      const unknown = unconfirmed.has(size) || unconfirmed.has(undefined);
      return {
        ...pack,
        size,
        isCurrent: size === currentSize,
        inStock: pack?.inStock || (unknown ? undefined : false)
      };
    });
};

export const WEIGHT_VARIANTS_TIMEOUT_MS = 4000;

export interface TobaccoWeights {
  weight?: number;
  options: WeightOption[];
  siblings: string[];
}

interface LoadTobaccoWeightsInput {
  brand: string | undefined;
  compositeId: string | undefined;
  fetchVariants: (
    brand: string,
    signal: AbortSignal
  ) => Promise<{ attributes?: WeightVariantAttributes }[]>;
  timeoutMs?: number;
  onUnavailable?: () => void;
}

export const loadTobaccoWeights = async ({
  brand,
  compositeId,
  fetchVariants,
  timeoutMs = WEIGHT_VARIANTS_TIMEOUT_MS,
  onUnavailable = markDegradedRender
}: LoadTobaccoWeightsInput): Promise<TobaccoWeights> => {
  if (!brand || !compositeId) return { options: [], siblings: [] };
  try {
    const rows = await withReadDeadline(
      (signal) => fetchVariants(brand, signal),
      timeoutMs,
      "Tobacco weight variants timed out"
    );
    const variants = rows.map((row) => row?.attributes);
    const current = variants.find(
      (variant) => variant?.compositeId === compositeId
    );
    return {
      weight: resolveTobaccoWeight(current?.product),
      options: buildWeightOptions(variants, compositeId),
      siblings: weightSiblings(variants, compositeId)
    };
  } catch (error) {
    console.error("Tobacco weight variants could not be loaded", error);
    onUnavailable();
    return { options: [], siblings: [] };
  }
};
