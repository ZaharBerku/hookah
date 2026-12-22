const introId = "listing-intro";

export const ListingIntro = ({ intro }: { intro?: string }) =>
  intro ? (
    <>
      <link rel="expect" href={`#${introId}`} blocking="render" />
      <p
        id={introId}
        className="text-black text-opacity-70 text-sm font-normal"
      >
        {intro}
      </p>
    </>
  ) : null;
