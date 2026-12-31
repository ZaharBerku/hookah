import { useTranslations } from "next-intl";
import { type FC, useEffect, useState } from "react";

import { type TimeLeft, runCountdown } from "./countdown";

interface HeroSaleProps {
  endsAt: number;
  onEnd: () => void;
}

const UNITS = [
  ["days", "unitDays"],
  ["hours", "unitHours"],
  ["minutes", "unitMinutes"],
  ["seconds", "unitSeconds"]
] as const;

const HeroSale: FC<HeroSaleProps> = ({ endsAt, onEnd }) => {
  const t = useTranslations("Home.Main.Hero");
  const [left, setLeft] = useState<TimeLeft>();

  useEffect(
    () =>
      runCountdown(endsAt, (next) => {
        if (next) setLeft(next);
        else onEnd();
      }),
    [endsAt, onEnd]
  );

  return (
    <span className="hero-sale" aria-hidden="true">
      <span className="hero-sale__label">{t("saleEndsIn")}</span>
      <span className="hero-sale__clock">
        {UNITS.map(([part, unit]) => (
          <span key={part} className="hero-sale__cell">
            <span className="hero-sale__value">
              {left ? String(left[part]).padStart(2, "0") : "––"}
            </span>
            <span className="hero-sale__unit">{t(unit)}</span>
          </span>
        ))}
      </span>
      <span className="hero-sale__cta">{t("choose")}</span>
    </span>
  );
};

export default HeroSale;
