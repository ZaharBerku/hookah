import PhotoSwipe from "photoswipe";
import "photoswipe/dist/photoswipe.css";

export interface LightboxItem {
  src: string;
  alt: string;
  width: number;
  height: number;
  element: HTMLElement | null;
}

let active: PhotoSwipe | null = null;

export const openLightbox = (items: LightboxItem[], index: number) => {
  if (active) return () => {};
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
  lightbox.on("destroy", () => {
    if (active === lightbox) active = null;
  });
  active = lightbox;
  lightbox.init();
  // close() is ignored while the opening animation runs, so cleanup destroys.
  return () => {
    if (active === lightbox) lightbox.destroy();
  };
};
