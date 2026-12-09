import { Icon } from "@/componets/atoms/Icon";
import clsx from "clsx";
import { FC } from "react";

import { type CmsImage, cmsImageUrl } from "@/utils/helpers/cmsImage";
import { Link } from "@/utils/navigation";

interface ColorProps {
  href: string;
  color: string;
  isSelected: boolean;
  name: string;
  imageData: CmsImage & { alternativeText?: string };
}

const Color: FC<ColorProps> = (props) => {
  const { href, color, isSelected, name, imageData } = props;
  const imageSrc = cmsImageUrl(imageData, 108);

  return (
    <Link
      prefetch={false}
      href={href}
      aria-label={name}
      aria-current={isSelected ? "page" : undefined}
      style={{
        backgroundColor: color || "transparent"
      }}
      className={clsx(
        "w-7 h-7 md:w-9 md:h-9 flex overflow-hidden relative justify-center items-center border border-black border-opacity-20 rounded-full",
        {
          "shadow-circle shadow-primary": isSelected
        }
      )}
    >
      {imageSrc && (
        <img
          src={imageSrc}
          loading="lazy"
          decoding="async"
          alt=""
          className="absolute inset-0 h-full w-full"
        />
      )}
      {isSelected && (
        <Icon
          type="CheckIcon"
          className={clsx("fill-white w-4 h-4 relative z-10 md:w-6 md:h-6", {
            "!fill-black": color === "#ffffff"
          })}
        />
      )}
    </Link>
  );
};

export { Color };
