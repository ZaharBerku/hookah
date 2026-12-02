import { withTimeout } from "@/lib/withTimeout";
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
  compositeId: string;
  size: number;
  href: string;
  inStock: boolean;
  isCurrent: boolean;
}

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

export const resolveTobaccoId = (product: ProductComponents) =>
  findTobaccoComponent(product)?.tobacco?.data?.documentId || undefined;

const preferred = (a: WeightOption, b: WeightOption) => {
  if (a.isCurrent !== b.isCurrent) return a.isCurrent ? a : b;
  if (a.inStock !== b.inStock) return a.inStock ? a : b;
  return a;
};

// A stale or copied productOdId can put another flavour in the group, so only
// products that point at the current product's tobacco entry count.
export const buildWeightOptions = (
  variants: (WeightVariantAttributes | null | undefined)[] | null | undefined,
  currentCompositeId: string | undefined
): WeightOption[] => {
  const current = variants?.find(
    (variant) => variant?.compositeId === currentCompositeId
  );
  const tobaccoId = resolveTobaccoId(current?.product);
  if (!currentCompositeId || !tobaccoId) return [];

  const bySize = new Map<number, WeightOption>();
  for (const variant of variants ?? []) {
    if (resolveTobaccoId(variant?.product) !== tobaccoId) continue;
    const size = resolveTobaccoWeight(variant?.product);
    const href = getProductHref(variant);
    if (size === undefined || !href || !variant?.compositeId) continue;
    const option: WeightOption = {
      compositeId: variant.compositeId,
      size,
      href,
      inStock: isInStock(variant.numberOf),
      isCurrent: variant.compositeId === currentCompositeId
    };
    const existing = bySize.get(size);
    bySize.set(size, existing ? preferred(existing, option) : option);
  }
  const options = Array.from(bySize.values()).sort((a, b) => a.size - b.size);
  const hasCurrent = options.some((option) => option.isCurrent);
  return hasCurrent && options.length > 1 ? options : [];
};

export const WEIGHT_VARIANTS_TIMEOUT_MS = 4000;

export interface TobaccoWeights {
  weight?: number;
  options: WeightOption[];
}

interface LoadTobaccoWeightsInput {
  productOdId: unknown;
  compositeId: string | undefined;
  fetchVariants: (productOdId: number) => Promise<any>;
  timeoutMs?: number;
}

export const loadTobaccoWeights = async ({
  productOdId,
  compositeId,
  fetchVariants,
  timeoutMs = WEIGHT_VARIANTS_TIMEOUT_MS
}: LoadTobaccoWeightsInput): Promise<TobaccoWeights> => {
  if (!Number.isInteger(productOdId) || !compositeId) return { options: [] };
  try {
    const data = await withTimeout(
      Promise.resolve().then(() => fetchVariants(productOdId as number)),
      timeoutMs,
      "Tobacco weight variants timed out"
    );
    const rows: ({ attributes?: WeightVariantAttributes } | null)[] =
      data?.products?.data ?? [];
    const variants = rows.map((row) => row?.attributes);
    const current = variants.find(
      (variant) => variant?.compositeId === compositeId
    );
    return {
      weight: resolveTobaccoWeight(current?.product),
      options: buildWeightOptions(variants, compositeId)
    };
  } catch (error) {
    console.error("Tobacco weight variants could not be loaded", error);
    return { options: [] };
  }
};
