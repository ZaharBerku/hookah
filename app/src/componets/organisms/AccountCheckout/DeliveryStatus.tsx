import { useTranslations } from "next-intl";

import type { CheckoutDefaults } from "@/hooks/useCheckoutDefaults";
import type { Profile } from "@/lib/accountClient";

export function DeliveryStatus({ defaults }: { defaults: CheckoutDefaults }) {
  const t = useTranslations("Account");
  if (!defaults.status) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-4 text-sm">
      {t("delivery." + defaults.status)}
      {defaults.status === "offline" && (
        <button
          type="button"
          className="min-h-11 font-medium text-primary-text underline underline-offset-4"
          onClick={defaults.retry}
        >
          {t("retry")}
        </button>
      )}
    </div>
  );
}

export function DeliveryAddress({
  delivery
}: {
  delivery: Profile["defaultDelivery"];
}) {
  const t = useTranslations("Account");
  if (!delivery) return null;
  return (
    <p className="break-words">
      {delivery.cityLabel},{" "}
      {delivery.deliveryType === "warehouse"
        ? delivery.warehouseLabel
        : [
            delivery.street,
            delivery.house,
            delivery.apartment &&
              t("delivery.apartment", { number: delivery.apartment })
          ]
            .filter(Boolean)
            .join(", ")}
    </p>
  );
}
