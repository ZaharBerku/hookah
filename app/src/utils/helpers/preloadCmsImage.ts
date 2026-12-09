import ReactDOM from "react-dom";

import type { CmsImageSources } from "@/utils/helpers/cmsImage";

type PreloadOptions = {
  as: "image";
  imageSrcSet?: string;
  imageSizes?: string;
  fetchPriority: "high";
  type?: string;
};
// eslint-disable-next-line no-unused-vars
type Preload = (...args: [string, PreloadOptions]) => void;

/** Asks early for the file the first `<source>` resolves to; React adds no preload for an image inside `<picture>`. */
export const preloadCmsImage = (sources: CmsImageSources, sizes: string) => {
  const first = sources.sources[0];
  const imageSrcSet = first?.srcSet ?? sources.srcSet;
  (ReactDOM as unknown as { preload?: Preload }).preload?.(sources.src, {
    as: "image",
    ...(imageSrcSet && { imageSrcSet, imageSizes: sizes }),
    fetchPriority: "high",
    ...(first && { type: first.type })
  });
};
