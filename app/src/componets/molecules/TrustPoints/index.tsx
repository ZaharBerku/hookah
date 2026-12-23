import { Icon } from "@/componets/atoms/Icon";
import type { IconType } from "@/componets/atoms/Icon/index.types";
import clsx from "clsx";
import { useTranslations } from "next-intl";
import type { FC } from "react";

import { Link } from "@/utils/navigation";

interface TrustPointsProps {
  className?: string;
  returnsOnlyDefective?: boolean;
}

const TrustPoints: FC<TrustPointsProps> = ({
  className,
  returnsOnlyDefective
}) => {
  const t = useTranslations("Delivery.trust");
  const items: { label: string; icon: IconType; href: string }[] = [
    { label: t("shipping"), icon: "TruckIcon", href: "/delivery-payment" },
    { label: t("payment"), icon: "WalletIcon", href: "/delivery-payment" },
    {
      label: t(returnsOnlyDefective ? "returnsDefectOnly" : "returns"),
      icon: "ReturnIcon",
      href: "/returns"
    }
  ];
  return (
    <ul className={clsx("grid grid-cols-3 gap-2 md:gap-4", className)}>
      {items.map(({ label, icon, href }) => (
        <li key={icon}>
          <Link
            href={href}
            className="flex h-full flex-col items-center gap-2 rounded-2xl bg-custom-accent-base px-2 py-3 text-center text-xs font-medium text-label md:flex-row md:gap-3 md:px-4 md:text-left md:text-sm md:hover:bg-light focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-text"
          >
            <Icon type={icon} className="h-6 w-6 shrink-0 text-primary-text" />
            {label}
          </Link>
        </li>
      ))}
    </ul>
  );
};

export { TrustPoints };
