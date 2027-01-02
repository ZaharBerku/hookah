import { CompanionProducts } from "@/componets/organisms/CompanionProducts";
import { CompatibleParts } from "@/componets/organisms/CompatibleParts";
import { CompatiblePartList } from "@/componets/organisms/CompatibleParts/CompatiblePartList";
import { getTranslations } from "next-intl/server";

import {
  addPageTags,
  confirmCatalogRender,
  shownProductPageTags
} from "@/lib/catalogRead";
import { loadCompanionProducts } from "@/lib/companionProducts";
import { selectCompanions } from "@/lib/companionSelection";
import { loadCompatibleParts } from "@/lib/compatibleParts";
import {
  loadRelatedGroup,
  type ProductPath,
  type RelatedProduct,
  selectRelatedProducts
} from "@/lib/relatedProducts";
import type { WeightOption } from "@/utils/catalog/tobaccoWeight";

interface ProductLinksProps {
  path: ProductPath;
  locale: "uk" | "ru";
  weightOptions?: WeightOption[];
}

export async function ProductLinks({
  path,
  locale,
  weightOptions = []
}: ProductLinksProps) {
  const compositeId = path[path.length - 1];
  const [parts, loaded, group] = await Promise.all([
    path[0] === "tobacco"
      ? []
      : loadCompatibleParts(compositeId, locale, { onPage: true }),
    path[0] === "pod"
      ? []
      : loadCompanionProducts(compositeId, locale, { onPage: true }),
    loadRelatedGroup(path, locale)
  ]);
  const partIds = parts.map((part) => part.compositeId);
  const companions = selectCompanions(loaded, partIds);
  const related = selectRelatedProducts(group, compositeId, [
    ...partIds,
    ...companions.map((item) => item.compositeId),
    ...weightOptions.flatMap(({ href, compositeId }) =>
      href && compositeId ? [compositeId] : []
    )
  ]);
  addPageTags(shownProductPageTags(related.map((item) => item.compositeId)));
  await confirmCatalogRender();
  return (
    <>
      <CompatibleParts
        compositeId={compositeId}
        locale={locale}
        parts={parts}
      />
      <CompanionProducts
        compositeId={compositeId}
        locale={locale}
        companions={companions}
      />
      <RelatedProducts
        compositeId={compositeId}
        locale={locale}
        items={related}
      />
    </>
  );
}

async function RelatedProducts({
  compositeId,
  locale,
  items
}: {
  compositeId: string;
  locale: "uk" | "ru";
  items: RelatedProduct[];
}) {
  if (!items.length) return null;
  const t = await getTranslations({ locale });
  return (
    <section aria-labelledby="related-products" className="py-2 md:py-10">
      <h2
        id="related-products"
        className="flex scroll-mt-[5.5rem] items-center gap-4 font-bold text-primary-text before:h-8.5 before:w-5 before:shrink-0 before:rounded before:bg-primary"
      >
        {t("RelatedProducts.heading")}
      </h2>
      <CompatiblePartList
        key={`${locale}/${compositeId}`}
        listName="related_products"
        items={items.map((item, index) => ({
          item_id: item.compositeId,
          item_name: item.name,
          index
        }))}
      >
        {items.map((item, index) => (
          <li key={item.href} className="min-w-0">
            <a
              href={item.href}
              data-part-index={index}
              className="group flex h-full min-h-[44px] scroll-my-[5.5rem] flex-col justify-center gap-1 break-words rounded-lg border border-secondary px-3 py-2 leading-[1.3] text-primary-content focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-text md:py-3"
            >
              <strong className="font-bold underline decoration-secondary underline-offset-2 group-hover:decoration-primary-text">
                {item.name}
              </strong>
              <span className="text-[0.8125rem] text-secondary-base">
                {t(
                  item.inStock
                    ? "Availability.isHave"
                    : "Availability.isNotHave"
                )}
              </span>
            </a>
          </li>
        ))}
      </CompatiblePartList>
    </section>
  );
}
