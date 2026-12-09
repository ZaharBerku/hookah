import { useTranslations } from "next-intl";
import type { FC } from "react";

import HeroSlide from "./HeroSlide";

const ThirdSlide: FC<{ deferred?: boolean }> = ({ deferred }) => {
  const t = useTranslations("Home.Main.Hero");
  return (
    <HeroSlide
      bannerId="home_accessory"
      href="/accessory"
      desktopSrc="/images/slide-3.webp"
      mobileSrc="/images/slide-3-mobile.webp"
      alt={t("accessories")}
      deferred={deferred}
    />
  );
};

export default ThirdSlide;
