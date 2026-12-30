"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

const LINK_CLASS = "underline";

export const OrderLimitNotice = ({ time }: { time: string }) => {
  const t = useTranslations("CheckOut");

  return (
    <div className="flex flex-col gap-2 text-sm text-accent-content">
      <p>{t("orderLimit", { time })}</p>
      <p>
        {t.rich("orderLimitContact", {
          instagram: (chunks: ReactNode) => (
            <a
              href="https://www.instagram.com/hookahstore.ua/"
              target="_blank"
              rel="noopener noreferrer"
              className={LINK_CLASS}
            >
              {chunks}
            </a>
          ),
          phone: (chunks: ReactNode) => (
            <a href="tel:+380636165809" className={LINK_CLASS}>
              {chunks}
            </a>
          )
        })}
      </p>
    </div>
  );
};
