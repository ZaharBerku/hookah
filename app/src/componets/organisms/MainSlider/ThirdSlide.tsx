import { useTranslations } from "next-intl";

import HeroSlide from "./HeroSlide";

const ThirdSlide = () => {
  const t = useTranslations("Home.Main.Hero");
  return (
    <HeroSlide
      bannerId="home_accessory"
      href="/accessory"
      desktopSrc="/images/slide-3.webp"
      mobileSrc="/images/slide-3-mobile.webp"
      alt={t("accessories")}
    />
  );
};

export default ThirdSlide;
