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
  compositeId?: string;
  size: number;
  href?: string;
  inStock: boolean;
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

export const resolveTobaccoId = (product: ProductComponents) =>
  findTobaccoComponent(product)?.tobacco?.data?.documentId || undefined;

const preferred = (a: WeightOption, b: WeightOption) => {
  if (a.inStock !== b.inStock) return a.inStock ? a : b;
  if (a.isCurrent !== b.isCurrent) return a.isCurrent ? a : b;
  return a;
};

export const buildWeightOptions = (
  variants: (WeightVariantAttributes | null | undefined)[] | null | undefined,
  currentCompositeId: string | undefined
): WeightOption[] => {
  const current = variants?.find(
    (variant) => variant?.compositeId === currentCompositeId
  );
  const tobaccoId = resolveTobaccoId(current?.product);
  const brand = current?.brand?.data?.attributes?.slug;
  if (
    !brand ||
    !tobaccoId ||
    !resolveTobaccoWeight(current?.product) ||
    !getProductHref(current)
  )
    return [];

  const sizes = new Set<number>(brand === "swipe" ? SWIPE_WEIGHTS : []);
  const bySize = new Map<number, WeightOption>();
  for (const variant of variants ?? []) {
    if (
      variant?.brand?.data?.attributes?.slug !== brand ||
      variant.category?.data?.attributes?.name !== "tobacco"
    )
      continue;
    const size = resolveTobaccoWeight(variant.product);
    const href = getProductHref(variant);
    if (size === undefined || !href) continue;
    sizes.add(size);
    if (resolveTobaccoId(variant.product) !== tobaccoId) continue;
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
  return Array.from(sizes)
    .sort((a, b) => a - b)
    .map(
      (size) => bySize.get(size) ?? { size, inStock: false, isCurrent: false }
    );
};

export const WEIGHT_VARIANTS_TIMEOUT_MS = 4000;

export interface TobaccoWeights {
  weight?: number;
  options: WeightOption[];
}

interface LoadTobaccoWeightsInput {
  brand: string | undefined;
  compositeId: string | undefined;
  fetchVariants: (
    brand: string
  ) => Promise<{ attributes?: WeightVariantAttributes }[]>;
  timeoutMs?: number;
}

export const loadTobaccoWeights = async ({
  brand,
  compositeId,
  fetchVariants,
  timeoutMs = WEIGHT_VARIANTS_TIMEOUT_MS
}: LoadTobaccoWeightsInput): Promise<TobaccoWeights> => {
  if (!brand || !compositeId) return { options: [] };
  try {
    const rows = await withTimeout(
      fetchVariants(brand),
      timeoutMs,
      "Tobacco weight variants timed out"
    );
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
