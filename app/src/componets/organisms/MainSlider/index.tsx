"use client";

import { Menu } from "@/componets/molecules";
import Autoplay from "embla-carousel-autoplay";
import useEmblaCarousel from "embla-carousel-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";

import type { BannerId } from "@/lib/storefrontAnalytics";

import HeroSale from "./HeroSale";
import HeroSlide from "./HeroSlide";
import { SWIPE_SALE_ENDS_AT } from "./countdown";
import { whenPageLoaded } from "./whenPageLoaded";

const SLIDES: {
  bannerId: BannerId;
  href: string;
  image: string;
  alt: "swipeSale" | "hookahGift" | "gingerLemonade" | "unltd" | "hookahs";
  saleEndsAt?: number;
}[] = [
  {
    bannerId: "home_swipe_sale",
    href: "/tobacco/swipe",
    image: "slide-8",
    alt: "swipeSale",
    saleEndsAt: SWIPE_SALE_ENDS_AT
  },
  {
    bannerId: "home_hookah_gift",
    href: "/hookah/hookah/1461-hookah-x-reverse-black-4583349471",
    image: "slide-7",
    alt: "hookahGift"
  },
  {
    bannerId: "home_ginger_lemonade",
    href: "/tobacco/swipe/2303-beznikotinova-sumish-swipe-ginger-lemonade-imbirnij-limonad-100-gr",
    image: "slide-5",
    alt: "gingerLemonade"
  },
  {
    bannerId: "home_unltd",
    href: "/accessory/chasha/hlyniani/unltd",
    image: "slide-4",
    alt: "unltd"
  },
  {
    bannerId: "home_hookah",
    href: "/hookah",
    image: "slide-1",
    alt: "hookahs"
  }
];

const MainSlider = () => {
  const t = useTranslations("Home.Main.Hero");
  const [viewportRef, carousel] = useEmblaCarousel({ loop: true }, [
    Autoplay({ delay: 5000, stopOnInteraction: false, playOnInit: false })
  ]);
  const [selected, setSelected] = useState(0);
  const [restShown, setRestShown] = useState(false);
  const [saleEnded, setSaleEnded] = useState(false);
  const endSale = useCallback(() => setSaleEnded(true), []);
  const slides = saleEnded
    ? SLIDES.filter((slide) => !slide.saleEndsAt)
    : SLIDES;

  useEffect(() => {
    if (restShown) return;
    return whenPageLoaded(window, carousel, () => setRestShown(true));
  }, [carousel, restShown]);

  useEffect(() => {
    if (!carousel || !restShown) return;
    const play = () => carousel.plugins().autoplay?.play();
    play();
    carousel.on("reInit", play);
    return () => {
      carousel.off("reInit", play);
    };
  }, [carousel, restShown]);

  useEffect(() => {
    if (!carousel) return;
    const handleSelect = () => setSelected(carousel.selectedScrollSnap());
    carousel.on("select", handleSelect);
    carousel.on("reInit", handleSelect);
    return () => {
      carousel.off("select", handleSelect);
      carousel.off("reInit", handleSelect);
    };
  }, [carousel]);

  return (
    <section className="flex gap-10 w-full relative">
      <div className="relative hidden lg:block w-60 shrink-0">
        <Menu
          compact
          classes={{ wrapper: "absolute z-20", list: "min-w-60" }}
        />
      </div>

      <div ref={viewportRef} className="hero-slider">
        <div className="hero-slider__track">
          {slides.map((slide, index) => (
            <div key={slide.bannerId} className="hero-slider__slide">
              <div className="hero-slider__frame aspect-[2/1]">
                <HeroSlide
                  bannerId={slide.bannerId}
                  href={slide.href}
                  desktopSrc={`/images/${slide.image}.webp`}
                  mobileSrc={`/images/${slide.image}-mobile.webp`}
                  alt={t(slide.alt)}
                  priority={index === 0}
                  deferred={index > 0 && !restShown}
                >
                  {slide.saleEndsAt !== undefined && (
                    <HeroSale endsAt={slide.saleEndsAt} onEnd={endSale} />
                  )}
                </HeroSlide>
              </div>
            </div>
          ))}
        </div>
        <div className="hero-slider__dots">
          {slides.map((slide, index) => (
            <button
              key={slide.bannerId}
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
