import { Icon } from "@/componets/atoms/Icon";
import { TrustPoints } from "@/componets/molecules/TrustPoints";
import { useTranslations } from "next-intl";

type DeliveryInfoProps = {
  adultsOnly?: boolean;
  returnsOnlyDefective?: boolean;
};

const DeliveryInfo = ({
  adultsOnly,
  returnsOnlyDefective
}: DeliveryInfoProps) => {
  const t = useTranslations("Delivery");
  return (
    <div className="flex flex-col w-full gap-2 mt-6 select-none">
      <span className={"font-bold text-lg text-black mb-4"}>{t("title")}</span>
      <ul className="flex flex-col gap-2">
        <li className="flex gap-2">
          <Icon className="w-6 h-6" type={"NovaIcon"} />
          {t("nova-pickup")}
        </li>
        <li className="flex gap-2">
          <Icon className="w-6 h-6" type={"NovaIcon"} />
          {t("nova-courier")}
        </li>
        {adultsOnly && <li className="flex gap-2">{t("adultsOnly")}</li>}
      </ul>
      <TrustPoints
        className="mt-4"
        returnsOnlyDefective={returnsOnlyDefective}
      />
    </div>
  );
};

export { DeliveryInfo };
