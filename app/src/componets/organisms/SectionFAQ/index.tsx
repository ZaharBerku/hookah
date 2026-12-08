import { Typography } from "@/componets/atoms/Typography";
import { getTranslations } from "next-intl/server";
import { FC } from "react";

import { parseFaqText } from "@/utils/faqText";
import { getLocale } from "@/utils/helpers";
import Link from "@/utils/navigation/link";

interface SectionFAQProps {
  nameTranslations: string;
  title?: string;
  params: {
    locale: "uk" | "ru";
  };
}

const SectionFAQ: FC<SectionFAQProps> = async ({
  nameTranslations,
  title,
  params
}) => {
  const locale = getLocale(params);
  const t = await getTranslations({
    locale,
    namespace: nameTranslations
  });
  return (
    <section className="flex flex-col w-full gap-16 justify-center items-center mt-24">
      <Typography
        tag="h2"
        variant="h1"
        className="!text-base-xl"
        text={title ?? t("title")}
      />
      <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
        {t
          .raw("faq")
          ?.map(
            (
              { title, subtitle }: { title: string; subtitle: string },
              index: number
            ) => {
              return (
                <div className="flex gap-4 flex-col" key={index}>
                  <Typography
                    tag="h3"
                    variant="h2"
                    className="!text-base text-black font-bold"
                  >
                    {title}
                  </Typography>
                  {parseFaqText(subtitle, locale).map((paragraph, index) => (
                    <p
                      key={index}
                      className="text-black text-opacity-70 text-sm font-normal"
                    >
                      {paragraph.map((part, partIndex) =>
                        typeof part === "string" ? (
                          part
                        ) : (
                          <Link
                            key={partIndex}
                            href={part.href}
                            className="underline"
                          >
                            {part.text}
                          </Link>
                        )
                      )}
                    </p>
                  ))}
                </div>
              );
            }
          )}
      </div>
    </section>
  );
};

export { SectionFAQ };
