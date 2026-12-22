import type { InitialProductList } from "@/utils/catalog/filters";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";

type ProductPreview = {
  attributes?: {
    previewImage?: { data?: { attributes?: { url?: unknown } } | null };
  };
};

function imageUrl(candidate: unknown) {
  if (typeof candidate !== "string") return;
  const value = candidate.trim();
  if (!/^https:\/\/[^/\s]/i.test(value)) return;
  try {
    const url = new URL(replaceS3WithCDN(value));
    if (url.username || url.password) return;
    const file = decodeURIComponent(url.pathname).split("/").at(-1)?.trim();
    if (
      !file ||
      /^(?:og-image\.png|product-placeholder\.svg|null|undefined)$/i.test(file)
    )
      return;
    return url.href;
  } catch {
    return;
  }
}

export function brandImages(
  logo: unknown,
  list: InitialProductList | null
): { url: string }[] {
  const logoUrl = imageUrl(logo);
  if (logoUrl) return [{ url: logoUrl }];
  for (const product of list?.products ?? []) {
    const preview = (product as ProductPreview | null)?.attributes
      ?.previewImage;
    const url = imageUrl(preview?.data?.attributes?.url);
    if (url) return [{ url }];
  }
  return [];
}
