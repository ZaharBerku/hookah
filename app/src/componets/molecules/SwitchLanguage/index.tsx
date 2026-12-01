"use client";

import cx from "clsx";
import { useLocale, useTranslations } from "next-intl";
import { FC } from "react";

import { usePathname, locales, useRouter } from "@/utils/navigation";

interface SwitchLanguageProps {
  className?: string;
  textClassName?: string;
  activeClassName?: string;
}

const SwitchLanguage: FC<SwitchLanguageProps> = ({
  className,
  textClassName = "text-dark",
  activeClassName = "text-primary-text"
}) => {
  const pathname = usePathname();
  const router = useRouter();
  const currentLocation = useLocale();
  const t = useTranslations("A11y");
  const handleChangeLanguage = (lang: "uk" | "ru") => {
    router.replace(pathname, { locale: lang });
  };
  return (
    <div className={cx(className, "w-fit")}>
      <div className="flex flex-col w-auto gap-2 relative w-fit">
        <div
          role="group"
          aria-label={t("language")}
          className={cx(
            "flex text-sm w-full whitespace-nowrap font-normal text-base uppercase",
            textClassName
          )}
        >
          {locales.map((local) => {
            const isCurrent = currentLocation === local;
            return (
              <button
                type="button"
                lang={local}
                aria-pressed={isCurrent}
                onClick={() => handleChangeLanguage(local)}
                key={local}
                className={cx(
                  "px-1.5 border-r border-dark last:border-none uppercase",
                  isCurrent && activeClassName
                )}
              >
                {local}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export { SwitchLanguage };
