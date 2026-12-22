import type { ReactNode } from "react";

const introId = "listing-intro";

const ListingIntro = ({
  intro,
  className = "text-black text-opacity-70 text-sm font-normal"
}: {
  intro?: ReactNode;
  className?: string;
}) =>
  intro ? (
    <>
      <link rel="expect" href={`#${introId}`} blocking="render" />
      <p id={introId} className={className}>
        {intro}
      </p>
    </>
  ) : null;

export { ListingIntro };
