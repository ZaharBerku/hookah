import { useTranslations } from "next-intl";

const DisabledCape = () => {
  const t = useTranslations("Availability");
  return (
    <div className="absolute rounded-lg inset-0 z-10 bg-white bg-opacity-70 flex items-start justify-start p-2 view-list:p-1">
      <span className="rounded-md bg-white px-2 py-1 text-xs font-medium text-label shadow-sm ring-1 ring-light-dark-accent">
        {t("isNotHave")}
      </span>
    </div>
  );
};

export { DisabledCape };
