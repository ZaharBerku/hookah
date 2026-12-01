import clsx from "clsx";
import { FC } from "react";

interface DescriptionProductProps {
  descriptions?: string;
  descriptionHtml?: string;
  className?: string;
}

const DescriptionProduct: FC<DescriptionProductProps> = ({
  descriptions,
  descriptionHtml,
  className
}) => {
  if (!descriptions && !descriptionHtml) {
    return null;
  }

  return descriptionHtml ? (
    <div
      className={clsx(
        "markdown text-3xs text-black text-opacity-60 font-normal",
        className
      )}
      dangerouslySetInnerHTML={{ __html: descriptionHtml }}
    />
  ) : (
    <p
      className={clsx(
        "text-3xs text-black text-opacity-60 font-normal",
        className
      )}
    >
      {descriptions}
    </p>
  );
};

export { DescriptionProduct };
