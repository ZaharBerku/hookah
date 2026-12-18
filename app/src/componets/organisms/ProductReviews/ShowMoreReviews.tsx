import { Button } from "@/componets/atoms/Button";
import { useTranslations } from "next-intl";
import type { FC } from "react";

interface ShowMoreReviewsProps {
  loading: boolean;
  failed: boolean;
  onClick: () => void;
}

const ShowMoreReviews: FC<ShowMoreReviewsProps> = ({
  loading,
  failed,
  onClick
}) => {
  const t = useTranslations("Reviews");
  return (
    <div className="flex flex-col items-center gap-2">
      <Button
        type="button"
        color="second"
        onClick={onClick}
        disabled={loading}
        aria-busy={loading}
        className="px-6 transition-transform duration-150 active:scale-[0.97]"
      >
        {t("more")}
      </Button>
      {failed && (
        <p role="alert" className="text-center text-sm text-accent-content">
          {t("errorLoad")}
        </p>
      )}
    </div>
  );
};

export { ShowMoreReviews };
