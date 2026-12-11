import { getTranslations } from "next-intl/server";

import { loadCompatibleParts } from "@/lib/compatibleParts";

import { CompatiblePartList } from "./CompatiblePartList";

interface CompatiblePartsProps {
  compositeId: string;
  locale: "uk" | "ru";
}

export async function CompatibleParts({
  compositeId,
  locale
}: CompatiblePartsProps) {
  const parts = await loadCompatibleParts(compositeId, locale, {
    onPage: true
  });
  if (!parts.length) return null;
  const t = await getTranslations({ locale });
  return (
    <section aria-labelledby="compatible-parts" className="py-2 md:py-10">
      <h2
        id="compatible-parts"
        className="flex scroll-mt-[5.5rem] items-center gap-4 font-bold text-primary-text before:h-8.5 before:w-5 before:shrink-0 before:rounded before:bg-primary"
      >
        {t("CompatibleParts.heading")}
      </h2>
      <CompatiblePartList
        key={`${locale}/${compositeId}`}
        items={parts.map((part, index) => ({
          item_id: part.compositeId,
          item_name: part.name,
          index
        }))}
      >
        {parts.map((part, index) => (
          <li key={part.href} className="min-w-0">
            <a
              href={part.href}
              data-part-index={index}
              className="group flex h-full min-h-[44px] scroll-my-[5.5rem] flex-wrap content-center items-center gap-[12px] rounded-lg border border-secondary px-[12px] py-[8px] leading-[1.3] text-primary-content focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-text md:py-[12px] md:leading-[1.35]"
            >
              {part.imageUrl && (
                <img
                  src={part.imageUrl}
                  alt={part.name}
                  aria-hidden="true"
                  width={56}
                  height={56}
                  loading="lazy"
                  decoding="async"
                  className="h-[56px] w-[56px] shrink-0 object-contain"
                />
              )}
              <span className="flex min-w-0 flex-[1_1_12rem] flex-col gap-[4px] break-words">
                <strong className="font-bold underline decoration-secondary underline-offset-2 group-hover:decoration-primary-text">
                  {part.name}
                </strong>
                <span className="text-[0.875rem]">{part.fit}</span>
                <span className="text-[0.8125rem] text-secondary-base">
                  {t(
                    part.inStock
                      ? "Availability.isHave"
                      : "Availability.isNotHave"
                  )}
                </span>
              </span>
            </a>
          </li>
        ))}
      </CompatiblePartList>
    </section>
  );
}
