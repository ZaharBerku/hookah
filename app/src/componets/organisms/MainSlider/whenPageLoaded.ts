import type { UseEmblaCarouselType } from "embla-carousel-react";

type Carousel = NonNullable<UseEmblaCarouselType[1]>;

export const whenPageLoaded = (
  win: Pick<Window, "addEventListener" | "removeEventListener"> & {
    document: Pick<Document, "readyState">;
  },
  carousel: Pick<Carousel, "on" | "off"> | undefined,
  callback: () => void
) => {
  if (win.document.readyState === "complete") {
    callback();
    return () => {};
  }
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    cleanup();
    callback();
  };
  const cleanup = () => {
    win.removeEventListener("load", run);
    carousel?.off("pointerDown", run);
    carousel?.off("select", run);
  };
  win.addEventListener("load", run);
  carousel?.on("pointerDown", run);
  carousel?.on("select", run);
  return cleanup;
};
