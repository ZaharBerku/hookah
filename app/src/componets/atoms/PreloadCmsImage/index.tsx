"use client";

import type { CmsImageSources } from "@/utils/helpers/cmsImage";
import { preloadCmsImage } from "@/utils/helpers/preloadCmsImage";

interface PreloadCmsImageProps {
  sources: CmsImageSources;
  sizes: string;
}

// A preload called from a server component travels as a hint in every RSC payload, prefetches included.
export const PreloadCmsImage = ({ sources, sizes }: PreloadCmsImageProps) => {
  preloadCmsImage(sources, sizes);
  return null;
};
