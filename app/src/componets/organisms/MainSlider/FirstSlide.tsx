import { useTranslations } from "next-intl";

import HeroSlide from "./HeroSlide";

const FirstSlide = () => {
  const t = useTranslations("Home.Main.Hero");
  return (
    <HeroSlide
      href="/hookah"
      desktopSrc="/images/slide-1.webp"
      mobileSrc="/images/slide-1-mobile.webp"
      alt={t("hookahs")}
      priority
    />
  );
};

export default FirstSlide;
