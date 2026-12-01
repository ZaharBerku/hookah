const SECTIONS = [
  "tobacco",
  "hookah",
  "coal",
  "accessory",
  "cart",
  "search",
  "new-products",
  "top-products",
  "discount-products"
].join("|");

// Visitors who chose Russian carry the next-intl cookie and keep the
// middleware's locale redirect; everyone else, crawlers included, gets a
// permanent one to the default locale.
export const legacyRedirects = [
  {
    source: "/",
    missing: [{ type: "cookie", key: "NEXT_LOCALE", value: "ru" }],
    destination: "/uk",
    permanent: true
  },
  {
    source: "/:locale(uk|ru)/cola/:path*",
    destination: "/:locale/coal/:path*",
    permanent: true
  },
  { source: "/cola/:path*", destination: "/uk/coal/:path*", permanent: true },
  {
    source: `/:section(${SECTIONS})/:path*`,
    destination: "/uk/:section/:path*",
    permanent: true
  },
  { source: "/hook2", destination: "/uk/hookah", permanent: true },
  { source: "/home-v4", destination: "/uk", permanent: true }
];
