import { CompatiblePartList } from "@/componets/organisms/CompatibleParts/CompatiblePartList";
import { getTranslations } from "next-intl/server";

import { loadCompanionProducts } from "@/lib/companionProducts";
import { selectCompanions } from "@/lib/companionSelection";
import { calculeteAmountWithDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";

interface CompanionProductsProps {
  compositeId: string;
  locale: "uk" | "ru";
  exclude?: string[] | Promise<string[]>;
}

export async function CompanionProducts({
  compositeId,
  locale,
  exclude = []
}: CompanionProductsProps) {
  const [loaded, excluded] = await Promise.all([
    loadCompanionProducts(compositeId, locale, { onPage: true }),
    exclude
  ]);
  const companions = selectCompanions(loaded, excluded);
  if (!companions.length) return null;
  const t = await getTranslations({ locale });
  return (
    <section aria-labelledby="companion-products" className="py-2 md:py-10">
      <h2
        id="companion-products"
        className="flex scroll-mt-[5.5rem] items-center gap-4 font-bold text-primary-text before:h-8.5 before:w-5 before:shrink-0 before:rounded before:bg-primary"
      >
        {t("CompanionProducts.heading")}
      </h2>
      <CompatiblePartList
        key={`${locale}/${compositeId}`}
        listName="companions_pdp"
        items={companions.map((item, index) => ({
          item_id: item.compositeId,
          item_name: item.name,
          index
        }))}
      >
        {companions.map((item, index) => {
          const discount = item.discount ?? 0;
          return (
            <li key={item.href} className="min-w-0">
              <a
                href={item.href}
                data-part-index={index}
                className="group flex h-full min-h-[44px] scroll-my-[5.5rem] flex-wrap content-center items-center gap-[12px] rounded-lg border border-secondary px-[12px] py-[8px] leading-[1.3] text-primary-content focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-text md:py-[12px] md:leading-[1.35]"
              >
                {item.imageUrl && (
                  <img
                    src={item.imageUrl}
                    alt={item.name}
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
                    {item.name}
                  </strong>
                  <span className="flex flex-wrap items-baseline gap-x-2 text-[0.875rem]">
                    <span className="font-bold">
                      ₴{calculeteAmountWithDiscount(item.price, discount)}
                    </span>
                    {discount > 0 && (
                      <del className="text-[0.8125rem] text-secondary-base">
                        ₴{item.price}
                      </del>
                    )}
                  </span>
                </span>
              </a>
            </li>
          );
        })}
      </CompatiblePartList>
    </section>
  );
}
