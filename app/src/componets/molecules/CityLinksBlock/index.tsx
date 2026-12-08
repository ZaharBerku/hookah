import { Typography } from "@/componets/atoms/Typography";
import { CityLinks } from "@/componets/molecules/CityLinks";
import { FC } from "react";

interface CityLinksBlockProps {
  blocks: (
    | { heading: string; links: { href: string; name: string }[] }
    | undefined
  )[];
}

const CityLinksBlock: FC<CityLinksBlockProps> = ({ blocks }) => {
  const shown = blocks.filter(Boolean) as NonNullable<
    CityLinksBlockProps["blocks"][number]
  >[];
  if (!shown.length) return null;
  return (
    <section className="flex flex-col w-full max-w-4xl gap-10 mt-24 mx-auto">
      {shown.map(({ heading, links }) => (
        <div className="flex flex-col gap-4" key={heading}>
          <Typography
            tag="h2"
            variant="h3"
            className="!text-base-lg"
            text={heading}
          />
          <CityLinks label={heading} links={links} className="" />
        </div>
      ))}
    </section>
  );
};

export { CityLinksBlock };
