import PhotoSwipe from "photoswipe";
import "photoswipe/dist/photoswipe.css";

export interface LightboxItem {
  src: string;
  alt: string;
  width: number;
  height: number;
  element: HTMLElement | null;
}

export const openLightbox = (items: LightboxItem[], index: number) => {
  const lightbox = new PhotoSwipe({
    dataSource: items.map(({ src, alt, width, height }) => ({
      src,
      alt,
      width,
      height
    })),
    index
  });
  lightbox.addFilter(
    "thumbEl",
    (thumbEl, _data, itemIndex) =>
      (items[itemIndex]?.element ?? thumbEl) as HTMLElement
  );
  lightbox.addFilter(
    "placeholderSrc",
    (placeholderSrc, slide) => items[slide.index]?.src ?? placeholderSrc
  );
  lightbox.init();
};
