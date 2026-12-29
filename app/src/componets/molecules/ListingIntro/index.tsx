import { TextLinks } from "@/componets/atoms/TextLinks";
import type { ReactNode } from "react";

const introId = "listing-intro";

const ListingIntro = ({
  intro,
  locale,
  className = "text-black text-opacity-70 text-sm font-normal"
}: {
  intro?: ReactNode;
  locale?: "uk" | "ru";
  className?: string;
}) =>
  intro ? (
    <>
      <link rel="expect" href={`#${introId}`} blocking="render" />
      <p id={introId} className={className}>
        {typeof intro === "string" && locale ? (
          <TextLinks text={intro} locale={locale} />
        ) : (
          intro
        )}
      </p>
    </>
  ) : null;

export { ListingIntro };
