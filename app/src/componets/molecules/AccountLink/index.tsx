import { Icon } from "@/componets/atoms/Icon";
import { useTranslations } from "next-intl";

import { Link } from "@/utils/navigation";

const AccountLink = () => {
  const t = useTranslations("A11y");
  return (
    <Link
      href="/account"
      prefetch={false}
      aria-label={t("account")}
      className="hidden p-2 md:block"
    >
      <Icon type="UserIcon" className="h-8 w-8 [&_path]:stroke-white" />
    </Link>
  );
};

const OrdersLink = () => {
  const t = useTranslations("A11y");
  return (
    <Link
      href="/orders"
      prefetch={false}
      aria-label={t("orders")}
      title={t("orders")}
      className="hidden p-2 text-white md:block"
    >
      <Icon type="TruckIcon" className="h-7 w-7" />
    </Link>
  );
};

export { AccountLink, OrdersLink };
