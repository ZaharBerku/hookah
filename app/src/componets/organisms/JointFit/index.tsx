import { CompatiblePartList } from "@/componets/organisms/CompatibleParts/CompatiblePartList";
import { getTranslations } from "next-intl/server";

import { JOINT_MM, type JointSource, loadJointItems } from "@/lib/jointFit";
import { calculeteAmountWithDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";

export const JOINT_FIT_ID = "joint-fit";

interface JointFitProps {
  compositeId: string;
  locale: "uk" | "ru";
  source: JointSource | null | Promise<JointSource | null>;
}

const suffix = (source: JointSource) =>
  source.role === "part" ? "Part" : "Bong";

export async function JointFitNote({
  locale,
  source: pending
}: Omit<JointFitProps, "compositeId">) {
  const source = await pending;
  if (!source) return null;
  const t = await getTranslations({ locale, namespace: "JointFit" });
  const mm = JOINT_MM[source.joint];
  return (
    <p className="text-sm text-primary-content">
      <strong>{t(`note${suffix(source)}`, { mm })}</strong>{" "}
      <a
        href={`#${JOINT_FIT_ID}`}
        className="underline decoration-secondary underline-offset-2 hover:decoration-primary-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-text"
      >
        {t(`link${suffix(source)}`)}
      </a>
    </p>
  );
}

export async function JointFit({
  compositeId,
  locale,
  source: pending
}: JointFitProps) {
  const source = await pending;
  if (!source) return null;
  const [items, t] = await Promise.all([
    loadJointItems(compositeId, source, locale),
    getTranslations({ locale, namespace: "JointFit" })
  ]);
  const mm = JOINT_MM[source.joint];
  const kind = suffix(source);
  return (
    <section aria-labelledby={JOINT_FIT_ID} className="py-2 md:py-10">
      <h2
        id={JOINT_FIT_ID}
        className="flex scroll-mt-[5.5rem] items-center gap-4 font-bold text-primary-text before:h-8.5 before:w-5 before:shrink-0 before:rounded before:bg-primary"
      >
        {t(`heading${kind}`, { mm })}
      </h2>
      <p className="mt-4 text-primary-content">{t(`text${kind}`, { mm })}</p>
      {items.length > 0 && (
        <>
          <p className="mt-4 text-sm text-primary-content">
            {t(`list${kind}`, { mm })}
          </p>
          <CompatiblePartList
            key={`${locale}/${compositeId}`}
            listName="joint_fit_pdp"
            items={items.map((item, index) => ({
              item_id: item.compositeId,
              item_name: item.name,
              index
            }))}
          >
            {items.map((item, index) => {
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
        </>
      )}
    </section>
  );
}
