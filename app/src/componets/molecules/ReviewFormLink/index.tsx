"use client";

import { useTranslations } from "next-intl";
import { FC } from "react";

import { REVIEW_FORM_ID } from "@/utils/catalog/reviews";
import { jumpSmoothly } from "@/utils/smoothJump";

const ReviewFormLink: FC = () => {
  const t = useTranslations("Reviews");
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden="true" className="text-sm text-secondary">
        ·
      </span>
      <a
        href={`#${REVIEW_FORM_ID}`}
        onClick={jumpSmoothly}
        className="inline-flex min-h-[24px] items-center rounded text-sm text-primary-text underline underline-offset-2 transition-colors hover:text-primary-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-text"
      >
        {t("formTitle")}
      </a>
    </span>
  );
};

export { ReviewFormLink };
