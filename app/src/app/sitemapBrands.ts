import { MetadataRoute } from "next";

import { type LastmodIndex, listingEntry } from "@/utils/seo/sitemapLastmod";

const brands = [
  {
    category: "tobacco",
    brand: "420"
  },
  {
    category: "tobacco",
    brand: "molfar"
  },
  {
    category: "tobacco",
    brand: "absolem"
  },
  {
    category: "tobacco",
    brand: "flow"
  },
  {
    category: "tobacco",
    brand: "indigo"
  },
  {
    category: "tobacco",
    brand: "swipe"
  },
  {
    category: "tobacco",
    brand: "white-smok"
  },
  {
    category: "tobacco",
    brand: "unity"
  },
  {
    category: "tobacco",
    brand: "yummy"
  },
  {
    category: "hookah",
    brand: "yahya"
  },
  {
    category: "hookah",
    brand: "gramm"
  },
  {
    category: "hookah",
    brand: "gipsy"
  },
  {
    category: "hookah",
    brand: "t-hookah"
  },
  {
    category: "hookah",
    brand: "2x2-hookah"
  },
  {
    category: "hookah",
    brand: "sunrise"
  },
  {
    category: "hookah",
    brand: "karma"
  },
  {
    category: "hookah",
    brand: "aroma"
  },
  {
    category: "hookah",
    brand: "tiaga"
  },
  {
    category: "hookah",
    brand: "totem"
  },
  {
    category: "hookah",
    brand: "hornet"
  },
  {
    category: "hookah",
    brand: "storm"
  },
  {
    category: "hookah",
    brand: "amotion"
  },
  {
    category: "hookah",
    brand: "moze"
  },
  {
    category: "hookah",
    brand: "adalya"
  },
  {
    category: "hookah",
    brand: "dschinni"
  },
  {
    category: "hookah",
    brand: "sunpipe"
  },
  {
    category: "hookah",
    brand: "hookah"
  },
  {
    category: "hookah",
    brand: "replica"
  }
];

export default function sitemapBrands(
  index: LastmodIndex
): MetadataRoute.Sitemap {
  return brands.flatMap(({ category, brand }) =>
    (["uk", "ru"] as const).map((locale) =>
      listingEntry(index, locale, `${category}/${brand}`, 0.5, "monthly")
    )
  );
}
