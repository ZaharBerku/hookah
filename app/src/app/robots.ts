import { MetadataRoute } from "next";

const noindexPaths = [
  "cart",
  "cart/checkout",
  "search",
  "favorites",
  "account",
  "account/profile"
];
const queryExceptions = ["uk", "ru"].flatMap((locale) =>
  noindexPaths.flatMap((path) => [
    `/${locale}/${path}?`,
    `/${locale}/${path}/?`
  ])
);

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: [...queryExceptions, "/*?page="],
        disallow: ["/404", "/500", "/*?", "/*?page=*&"]
      }
    ],
    sitemap: `${process.env.NEXT_PUBLIC_BASE_URL}/sitemap.xml`
  };
}
