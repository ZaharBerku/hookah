import { MetadataRoute } from "next";

import { type LastmodIndex, listingEntry } from "@/utils/seo/sitemapLastmod";

const types = [
  {
    category: "coal",
    type: "gorihove",
    brands: ["gresco"]
  },
  {
    category: "coal",
    type: "kokosove",
    brands: [
      "yahya",
      "gorilla",
      "escobar",
      "coaleco",
      "phoenix",
      "tom-coco-gold",
      "unity",
      "garden",
      "ignis"
    ]
  },
  {
    category: "accessory",
    type: "kalaudi",
    brands: ["yahya", "ocean-hookah", "kaloud", "mig"]
  },
  {
    category: "accessory",
    type: "kolbi",
    brands: ["yahya", "gorilla"]
  },
  {
    category: "accessory",
    type: "shhipczi",
    brands: ["yahya", "gramm", "embery", "gorilla"]
  },
  {
    category: "accessory",
    type: "shlangi",
    brands: ["yahya", "hornet", "kaya", "amy", "embery", "paradise"]
  },
  {
    category: "accessory",
    type: "chasha",
    brands: ["gorilla", "solaris", "lavart", "embery", "karma", "gusto-bowls"]
  },
  {
    category: "accessory",
    type: "personalni-mundshtuki",
    brands: ["yahya", "gusto-bowls", "lavart"]
  },
  {
    category: "accessory",
    type: "mundshtuki",
    brands: []
  },
  {
    category: "accessory",
    type: "ushhilnyuvachi",
    brands: ["yahya", "hornet", "kaya"]
  }
];

export default function sitemapTypes(
  index: LastmodIndex
): MetadataRoute.Sitemap {
  return types.flatMap(({ category, type, brands }) =>
    [type, ...brands.map((brand) => `${type}/${brand}`)].flatMap((path) =>
      (["ru", "uk"] as const).map((locale) =>
        listingEntry(index, locale, `${category}/${path}`, 0.5, "monthly")
      )
    )
  );
}
