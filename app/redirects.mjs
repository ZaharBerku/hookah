const SECTIONS = [
  "tobacco",
  "hookah",
  "coal",
  "accessory",
  "bong",
  "pod",
  "cart",
  "search",
  "new-products",
  "top-products",
  "discount-products",
  "delivery-payment",
  "returns",
  "contacts",
  "about",
  "blog"
].join("|");

// Only visitors with no Russian preference get the permanent redirect;
// the rest keep next-intl's locale detection in the middleware.
export const legacyRedirects = [
  {
    source: "/",
    missing: [
      { type: "cookie", key: "NEXT_LOCALE", value: "ru" },
      {
        type: "header",
        key: "accept-language",
        value: "(?:.*[,\\s])?ru(?:[-;,].*)?"
      }
    ],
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
    source: `/:section(${SECTIONS})`,
    destination: "/uk/:section",
    permanent: true
  },
  {
    source: `/:section(${SECTIONS})/:path*`,
    destination: "/uk/:section/:path*",
    permanent: true
  },
  {
    source: "/:locale(uk|ru)/accessory/:type/:brand/:product(1013(?:-[^/]*)?)",
    destination:
      "/:locale/accessory/inshi-aksesuary-dlia-kalianu/hornet/957-pruzhina-dlya-shlanga-kalyanu-hornet-black",
    permanent: true
  },
  { source: "/hook2", destination: "/uk/hookah", permanent: true },
  { source: "/home-v4", destination: "/uk", permanent: true }
];
