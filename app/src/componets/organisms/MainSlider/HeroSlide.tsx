import type { FC, ReactNode } from "react";

import { trackPromotionClick, type BannerId } from "@/lib/storefrontAnalytics";
import { DESKTOP_MEDIA, MOBILE_MEDIA } from "@/utils/breakpoints";
import { Link } from "@/utils/navigation";

interface HeroSlideProps {
  bannerId: BannerId;
  href: string;
  desktopSrc: string;
  mobileSrc: string;
  alt: string;
  priority?: boolean;
  deferred?: boolean;
  children?: ReactNode;
}

const HeroSlide: FC<HeroSlideProps> = ({
  bannerId,
  href,
  desktopSrc,
  mobileSrc,
  alt,
  priority = false,
  deferred = false,
  children
}) => {
  return (
    <Link
      href={href}
      className="relative rounded-lg"
      onClick={(event) => {
        if (!event.defaultPrevented && event.button === 0)
          trackPromotionClick(bannerId);
      }}
      onAuxClick={(event) => {
        if (!event.defaultPrevented && event.button === 1)
          trackPromotionClick(bannerId);
      }}
    >
      {priority && (
        <>
          <link
            rel="preload"
            as="image"
            href={mobileSrc}
            media={MOBILE_MEDIA}
            fetchPriority="high"
          />
          <link
            rel="preload"
            as="image"
            href={desktopSrc}
            media={DESKTOP_MEDIA}
            fetchPriority="high"
          />
        </>
      )}
      {deferred ? (
        <span className="sr-only" role="img" aria-label={alt} />
      ) : (
        <picture>
          <source media={MOBILE_MEDIA} srcSet={mobileSrc} />
          <img
            src={desktopSrc}
            loading={priority ? "eager" : "lazy"}
            fetchPriority={priority ? "high" : undefined}
            decoding="async"
            alt={alt}
            className="rounded-lg w-full h-full object-contain"
          />
        </picture>
      )}
      {!deferred && children}
    </Link>
  );
};

export default HeroSlide;
