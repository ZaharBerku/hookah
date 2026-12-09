import { useTranslations } from "next-intl";
import type { FC } from "react";

import HeroSlide from "./HeroSlide";

const SecondSlide: FC<{ deferred?: boolean }> = ({ deferred }) => {
  const t = useTranslations("Home.Main.Hero");
  return (
    <HeroSlide
      bannerId="home_tobacco"
      href="/tobacco"
      desktopSrc="/images/slide-2.webp"
      mobileSrc="/images/slide-2-mobile.webp"
      alt={t("tobacco")}
      deferred={deferred}
    />
  );
};

export default SecondSlide;
