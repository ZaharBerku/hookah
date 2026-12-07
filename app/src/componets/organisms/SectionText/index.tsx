import { TextLinks } from "@/componets/atoms/TextLinks";
import { Typography } from "@/componets/atoms/Typography";
import { FC } from "react";

export interface TextSection {
  title: string;
  paragraphs: string[];
}

interface SectionTextProps {
  sections?: TextSection[] | null;
  locale: "uk" | "ru";
}

const SectionText: FC<SectionTextProps> = ({ sections, locale }) => {
  if (!sections?.length) return null;
  return (
    <section className="flex flex-col w-full max-w-4xl gap-10 mt-24 self-center">
      {sections.map(({ title, paragraphs }) => (
        <div className="flex flex-col gap-4" key={title}>
          <Typography
            tag="h2"
            variant="h3"
            className="!text-base-lg"
            text={title}
          />
          {paragraphs.map((paragraph, index) => (
            <p
              key={index}
              className="text-black text-opacity-70 text-sm font-normal leading-relaxed"
            >
              <TextLinks text={paragraph} locale={locale} />
            </p>
          ))}
        </div>
      ))}
    </section>
  );
};

export { SectionText };
