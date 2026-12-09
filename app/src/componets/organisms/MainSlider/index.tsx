"use client";

import { Menu } from "@/componets/molecules";
import Autoplay from "embla-carousel-autoplay";
import useEmblaCarousel from "embla-carousel-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

import FirstSlide from "./FirstSlide";
import SecondSlide from "./SecondSlide";
import ThirdSlide from "./ThirdSlide";

const SLIDES = [FirstSlide, SecondSlide, ThirdSlide];

const MainSlider = () => {
  const t = useTranslations("Home.Main.Hero");
  const [viewportRef, carousel] = useEmblaCarousel({ loop: true }, [
    Autoplay({ delay: 5000, stopOnInteraction: false })
  ]);
  const [selected, setSelected] = useState(0);

  const [restShown, setRestShown] = useState(false);

  useEffect(() => {
    if (restShown) return;
    const show = () => setRestShown(true);
    if (document.readyState === "complete") return show();
    window.addEventListener("load", show);
    carousel?.on("pointerDown", show).on("select", show);
    return () => {
      window.removeEventListener("load", show);
      carousel?.off("pointerDown", show).off("select", show);
    };
  }, [carousel, restShown]);

  useEffect(() => {
    if (!carousel) return;
    const handleSelect = () => setSelected(carousel.selectedScrollSnap());
    carousel.on("select", handleSelect);
    return () => {
      carousel.off("select", handleSelect);
    };
  }, [carousel]);

  return (
    <section className="flex gap-10 w-full relative">
      <div className="relative hidden lg:block max-w-74 w-full">
        <Menu
          classes={{ wrapper: "absolute min-w-74 z-20", list: "min-w-74" }}
        />
      </div>

      <div ref={viewportRef} className="hero-slider">
        <div className="hero-slider__track">
          {SLIDES.map((Slide, index) => (
            <div key={index} className="hero-slider__slide">
              <div className="hero-slider__frame aspect-[2/1]">
                <Slide deferred={index > 0 && !restShown} />
              </div>
            </div>
          ))}
        </div>
        <div className="hero-slider__dots">
          {SLIDES.map((_, index) => (
            <button
              key={index}
              type="button"
              className="hero-slider__dot"
              aria-label={t("goToSlide", { slide: index + 1 })}
              aria-current={index === selected ? "true" : undefined}
              onClick={() => carousel?.scrollTo(index)}
            />
          ))}
        </div>
      </div>
    </section>
  );
};

export default MainSlider;
