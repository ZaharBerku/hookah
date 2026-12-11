import { TextLinks } from "@/componets/atoms/TextLinks";
import { Typography } from "@/componets/atoms/Typography";
import { FC, ReactNode } from "react";

export interface TextSection {
  title?: string;
  paragraphs: string[];
  items?: string[];
}

interface SectionTextProps {
  sections?: TextSection[] | null;
  locale: "uk" | "ru";
  children?: ReactNode;
}

const SectionText: FC<SectionTextProps> = ({ sections, locale, children }) => {
  if (!sections?.length) return null;
  return (
    <section className="flex flex-col w-full max-w-4xl gap-10 mt-24 mx-auto">
      {sections.map(({ title, paragraphs, items }, index) => (
        <div className="flex flex-col gap-4" key={title ?? index}>
          {title ? (
            <Typography
              tag="h2"
              variant="h3"
              className="!text-base-lg"
              text={title}
            />
          ) : null}
          {paragraphs.map((paragraph, index) => (
            <p
              key={index}
              className="text-black text-opacity-70 text-sm font-normal leading-relaxed"
            >
              <TextLinks text={paragraph} locale={locale} />
            </p>
          ))}
          {items?.length ? (
            <ul className="flex flex-col gap-2 pl-5 list-disc text-black text-opacity-70 text-sm font-normal leading-relaxed">
              {items.map((item, index) => (
                <li key={index}>
                  <TextLinks text={item} locale={locale} />
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ))}
      {children}
    </section>
  );
};

export { SectionText };
