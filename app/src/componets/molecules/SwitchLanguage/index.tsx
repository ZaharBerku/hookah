"use client";

import cx from "clsx";
import { useLocale, useTranslations } from "next-intl";
import { FC } from "react";

import { accountAddress } from "@/lib/accountReturn";
import { usePathname, locales, useRouter } from "@/utils/navigation";

interface SwitchLanguageProps {
  className?: string;
  textClassName?: string;
  activeClassName?: string;
  variant?: "inline" | "segmented";
}

const SwitchLanguage: FC<SwitchLanguageProps> = ({
  className,
  textClassName = "text-dark",
  activeClassName = "text-primary-text",
  variant = "inline"
}) => {
  const pathname = usePathname();
  const router = useRouter();
  const currentLocation = useLocale();
  const t = useTranslations("A11y");
  const handleChangeLanguage = (lang: "uk" | "ru") => {
    if (pathname === "/account") {
      router.replace(accountAddress(window.location.search), { locale: lang });
      return;
    }
    const alternate = document.head.querySelector<HTMLLinkElement>(
      `link[rel="alternate"][hreflang="${lang}"]`
    );
    if (alternate) {
      const target = new URL(alternate.href).pathname;
      const prefix = `/${lang}`;
      if (target === prefix || target.startsWith(prefix + "/")) {
        const localizedPath = target.slice(prefix.length) || "/";
        const { search } = window.location;
        router.replace(localizedPath + (/[[\]]/.test(search) ? "" : search), {
          locale: lang
        });
        return;
      }
    }
    if (document.querySelector("[data-blog-article]")) {
      router.replace("/blog", { locale: lang });
      return;
    }
    router.replace(pathname, { locale: lang });
  };
  if (variant === "segmented") {
    return (
      <div
        role="group"
        aria-label={t("language")}
        className={cx(
          "grid grid-cols-2 gap-1 rounded-xl bg-custom-accent-base p-1",
          className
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
                "min-h-[44px] rounded-lg text-base font-bold uppercase focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-text",
                isCurrent ? "bg-black text-white" : "text-black"
              )}
            >
              {local}
            </button>
          );
        })}
      </div>
    );
  }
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
