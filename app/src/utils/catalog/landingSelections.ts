import type { CitySlug } from "./catalogLandings";
import type { ListFilters } from "./filters";
import { type SortOption, sortFields } from "./sort";

// A city selection never shows more cards than it lists.
export const SELECTION_SIZE = 24;
// Below this many cards a selection is reported as thin.
export const MIN_SELECTION_SIZE = 8;
// Fill-up products need this many units, so a model about to sell out is never added.
export const FILL_MIN_UNITS = 2;

export interface SelectionCondition {
  field: string;
  operator: "eq" | "ne" | "in" | "notIn" | "lt" | "lte" | "gt" | "gte";
  value: string | number | boolean | readonly (string | number)[];
}

export interface LandingSelection {
  // Product odIds in display order; the name only labels the entry.
  products: readonly { id: number; name: string }[];
  // Conditions, all together, for products that take the place of sold-out listed ones.
  fill?: readonly SelectionCondition[];
  fillSort?: SortOption;
}

export type SelectionSectionKey = "hookah" | "swipe" | "pod";

const product = (id: number, name: string) => ({ id, name });

// Brands the store does not sell or keeps only a few units of; a fill-up never adds them.
const UNPROMOTED_HOOKAH_BRANDS = [
  "hi-tech",
  "t-hookah",
  "oduman",
  "2x2-hookah",
  "koress",
  "mamay-custom",
  "hoob",
  "khalil-mamoon",
  "maklaud",
  "khmara",
  "alpha-hookah",
  "sky-hookah",
  "amy",
  "cascade",
  "kaya",
  "dud",
  "nube",
  "easy-blow",
  "soft-smoke",
  "snake",
  "paradise",
  "sunpipe",
  "moze",
  "amotion",
  "storm",
  "adalya",
  "replica"
];

const FILL: Record<SelectionSectionKey, readonly SelectionCondition[]> = {
  hookah: [
    { field: "brand.slug", operator: "notIn", value: UNPROMOTED_HOOKAH_BRANDS }
  ],
  swipe: [{ field: "numberOf", operator: "gte", value: FILL_MIN_UNITS }],
  pod: [{ field: "numberOf", operator: "gte", value: FILL_MIN_UNITS }]
};

export const LANDING_SELECTIONS: Record<
  SelectionSectionKey,
  Partial<Record<CitySlug, LandingSelection>>
> = {
  hookah: {
    kyiv: {
      products: [
        product(916, "kalyan-hornet-capsule-fioletovij"),
        product(227, "kalyan-yahya-snake"),
        product(932, "kalyan-hornet-nozzle-black"),
        product(213, "kalyan-yahya-nozzle-chornij"),
        product(587, "shahta-kalyanu-gramm-solo-black"),
        product(594, "kalyan-yahya-net-gold"),
        product(783, "shahta-kalyanu-aroma-yankee-bilij"),
        product(762, "shahta-kalyanu-aroma-lima-temno-korichnevij"),
        product(745, "shahta-kalyanu-aroma-bravo-chervonij"),
        product(597, "kalyan-yahya-elegance-ss-01"),
        product(656, "shahta-kalyanu-karma-3-1-black"),
        product(826, "shahta-kalyanu-totem-idol-full-black")
      ],
      fill: FILL.hookah
    },
    kharkiv: {
      products: [
        product(934, "kalyan-hornet-tower-mini"),
        product(931, "kalyan-hornet-max-zelenij"),
        product(926, "kalyan-hornet-m490-bilij"),
        product(756, "shahta-kalyanu-aroma-golf-chornij"),
        product(786, "shahta-kalyanu-aroma-zulu-bilo-biryuzovij"),
        product(286, "shahta-kalyanu-gramm-eco-mini-korichnevij"),
        product(288, "shahta-kalyanu-gramm-era-alien"),
        product(647, "shahta-kalyanu-karma-1-2-black"),
        product(820, "shahta-kalyanu-tiaga-astra-crystal-fioletovij"),
        product(187, "kal-ya-n-yahya-sky-sriblyastij"),
        product(204, "kal-ya-n-yahya-kernel-mini-chornij"),
        product(902, "shahta-kalyanu-hornet-a-chervonij")
      ],
      fill: FILL.hookah
    },
    odesa: {
      products: [
        product(752, "shahta-kalyanu-aroma-charlie-mini-chornij"),
        product(777, "shahta-kalyanu-aroma-tango-sinij"),
        product(806, "shahta-kalyanu-tiaga-bita-rozhevij"),
        product(887, "kalyan-totem-monolit-micra-orange-acid"),
        product(644, "shahta-kalyanu-karma-1-1-black"),
        product(897, "shahta-kalyanu-totem-monolit-ultra-wood-pure"),
        product(225, "kalyan-yahya-skull-chervonij"),
        product(920, "kalyan-hornet-eco-03"),
        product(908, "shahta-kalyanu-hornet-b-zhovtij"),
        product(912, "shahta-kalyanu-hornet-c-zhovtij"),
        product(248, "kalyan-yahya-minimal-sinij"),
        product(925, "kalyan-hornet-futr")
      ],
      fill: FILL.hookah
    },
    dnipro: {
      products: [
        product(770, "shahta-kalyanu-aroma-oscar-sinij"),
        product(667, "shahta-kalyanu-karma-3-3-brown"),
        product(636, "shahta-kalyanu-karma-0-0-black"),
        product(913, "kalyan-hornet-capsule-bilij"),
        product(918, "kalyan-hornet-eco-01"),
        product(922, "kalyan-hornet-flash-fioletovij"),
        product(923, "kalyan-hornet-flash-sinij"),
        product(191, "kal-ya-n-gramm-solo-chornij"),
        product(780, "shahta-kalyanu-aroma-x-ray-bilij"),
        product(799, "shahta-kalyanu-aroma-uniform-bilij"),
        product(753, "shahta-kalyanu-aroma-delta-chornij"),
        product(208, "kal-ya-n-yahya-spray-chornij")
      ],
      fill: FILL.hookah
    },
    lviv: {
      products: [
        product(234, "kalyan-yahya-stick"),
        product(919, "kalyan-hornet-eco-02"),
        product(245, "kalyan-yahya-lotus-click-mini-chervonij"),
        product(924, "kalyan-hornet-flash-zhovtij"),
        product(740, "shahta-kalyanu-aroma-mini-bilij"),
        product(812, "shahta-kalyanu-tiaga-iris-rozhevij"),
        product(759, "shahta-kalyanu-aroma-kilo-chervonij"),
        product(731, "shahta-kalyanu-aroma-mike-zhuravlinnij"),
        product(933, "kalyan-hornet-ss01"),
        product(299, "shahta-kalyana-gipsy-fioletovij"),
        product(662, "shahta-kalyanu-karma-3-2-yellow"),
        product(652, "shahta-kalyanu-karma-3-0-mini-black")
      ],
      fill: FILL.hookah
    }
  },
  swipe: {
    kyiv: {
      products: [
        product(1397, "beztyutyunova-sumish-swipe-pink-lemonade-250-g"),
        product(1366, "beztyutyunova-sumish-swipe-melon-250-g"),
        product(1379, "beztyutyunova-sumish-swipe-lemon-250-g"),
        product(1395, "beztyutyunova-sumish-swipe-morning-flakes-250-g"),
        product(
          693,
          "beznikotinova-sumish-swipe-mango-orange-mint-mango-apelsin-m-yata-100-gr"
        ),
        product(682, "beznikotinova-sumish-swipe-currant-smorodina-100-gr"),
        product(
          719,
          "beznikotinova-sumish-swipe-grape-juice-vinograd-sik-100-gr"
        ),
        product(1381, "beztyutyunova-sumish-swipe-raspberry-250-g"),
        product(705, "beznikotinova-sumish-swipe-peach-persik-100-gr"),
        product(
          158,
          "beztyutyunova-sumish-swipe-lollipops-osvizhayuchij-lodyanik-50-gr"
        ),
        product(708, "beznikotinova-sumish-swipe-pineapple-ananas-100-gr"),
        product(
          160,
          "beztyutyunova-sumish-swipe-triple-berry-fizz-yagidna-shipuchka-50-gr"
        ),
        product(144, "beztyutyunova-sumish-swipe-mango-mango-50-gr"),
        product(
          148,
          "beztyutyunova-sumish-swipe-melon-watermelon-dinya-kavun-50-gr"
        )
      ],
      fill: FILL.swipe
    },
    kharkiv: {
      products: [
        product(1362, "beztyutyunova-sumish-swipe-grenade-crush-250-g"),
        product(1387, "beztyutyunova-sumish-swipe-mors-250-g"),
        product(1363, "beztyutyunova-sumish-swipe-pear-250-g"),
        product(1393, "beztyutyunova-sumish-swipe-strawberry-250-g"),
        product(691, "beznikotinova-sumish-swipe-lime-crush-lajm-krash-100-gr"),
        product(
          670,
          "beznikotinova-sumish-swipe-cherry-splash-cherri-splesh-100-gr"
        ),
        product(
          680,
          "beznikotinova-sumish-swipe-coconut-shake-kokos-shejk-100-gr"
        ),
        product(1380, "beztyutyunova-sumish-swipe-mint-250-g"),
        product(
          702,
          "beznikotinova-sumish-swipe-passion-fruit-marakuya-100-gr"
        ),
        product(146, "beztyutyunova-sumish-swipe-melon-dinya-50-gr"),
        product(
          707,
          "beznikotinova-sumish-swipe-pina-colada-pina-kolada-100-gr"
        ),
        product(156, "beztyutyunova-sumish-swipe-bubble-gum-zhujka-50-gr"),
        product(
          136,
          "beztyutyunova-sumish-swipe-pinky-twist-grejpfrut-malina-poluniczya-50-gr"
        ),
        product(139, "beztyutyunova-sumish-swipe-berry-splash-yagodi-50-gr")
      ],
      fill: FILL.swipe
    },
    odesa: {
      products: [
        product(1382, "beztyutyunova-sumish-swipe-mango-orange-mint-250-g"),
        product(1386, "beztyutyunova-sumish-swipe-margarita-250-g"),
        product(1358, "beztyutyunova-sumish-swipe-pineapple-mango-250-g"),
        product(1390, "beztyutyunova-sumish-swipe-peach-250-g"),
        product(679, "beznikotinova-sumish-swipe-bubble-gum-babl-gam-100-gr"),
        product(1376, "beztyutyunova-sumish-swipe-cola-250-g"),
        product(671, "beznikotinova-sumish-swipe-apple-punch-epl-panch-100-gr"),
        product(711, "beznikotinova-sumish-swipe-strawberry-poluniczya-100-gr"),
        product(
          684,
          "beznikotinova-sumish-swipe-frost-boost-frost-bust-100-gr"
        ),
        product(
          133,
          "beztyutyunova-sumish-swipe-morning-flakes-plastivczi-50-gr"
        ),
        product(703, "beznikotinova-sumish-swipe-peach-tea-persik-chaj-100-gr"),
        product(
          154,
          "beztyutyunova-sumish-swipe-watermelon-currant-kavun-smorodina-50-gr"
        ),
        product(128, "beztyutyunova-sumish-swipe-cherry-splash-vishnya-50-gr"),
        product(
          135,
          "beztyutyunova-sumish-swipe-orangecello-oranzhchello-50-gr"
        )
      ],
      fill: FILL.swipe
    },
    dnipro: {
      products: [
        product(1359, "beztyutyunova-sumish-swipe-cherry-splash-250-g"),
        product(1389, "beztyutyunova-sumish-swipe-orangecello-250-g"),
        product(1372, "beztyutyunova-sumish-swipe-watermelon-currant-250-g"),
        product(714, "beznikotinova-sumish-swipe-tiramisu-tiramisu-100-gr"),
        product(
          675,
          "beznikotinova-sumish-swipe-banana-cherry-banan-vishnya-100-gr"
        ),
        product(1361, "beztyutyunova-sumish-swipe-grape-limeade-250-g"),
        product(
          335,
          "beztyutyunova-sumish-swipe-pina-colada-pina-kolada-50-gr"
        ),
        product(1378, "beztyutyunova-sumish-swipe-lemongrass-250-g"),
        product(
          674,
          "beznikotinova-sumish-swipe-apple-tart-yabluko-tart-100-gr"
        ),
        product(
          718,
          "beznikotinova-sumish-swipe-pineapple-mango-ananas-mango-100-gr"
        ),
        product(700, "beznikotinova-sumish-swipe-mors-mors-100-gr"),
        product(
          149,
          "beztyutyunova-sumish-swipe-passion-orange-apelsin-marakujya-50-gr"
        ),
        product(155, "beztyutyutnova-sumish-swipe-cola-kola-50-gr"),
        product(138, "beztyutyunova-sumish-swipe-strawberry-poluniczya-50-gr")
      ],
      fill: FILL.swipe
    },
    lviv: {
      products: [
        product(1360, "beztyutyunova-sumish-swipe-grape-juice-250-g"),
        product(1369, "beztyutyunova-sumish-swipe-zhushenka-250-g"),
        product(1370, "beztyutyunova-sumish-swipe-kiwi-bloom-250-g"),
        product(
          712,
          "beznikotinova-sumish-swipe-triple-berry-fizz-tripl-berri-fizz-100-gr"
        ),
        product(
          701,
          "beznikotinova-sumish-swipe-orangecello-oranzhchello-100-gr"
        ),
        product(694, "beznikotinova-sumish-swipe-mango-mango-100-gr"),
        product(1392, "beztyutyunova-sumish-swipe-peach-tea-250-g"),
        product(
          706,
          "beznikotinova-sumish-swipe-pink-lemonade-pink-lemonejd-100-gr"
        ),
        product(159, "beztyutyunova-sumish-swipe-tira-mi-su-tiramisu-50-gr"),
        product(1401, "beztyutyunova-sumish-swipe-lollipops-250-g"),
        product(688, "beznikotinova-sumish-swipe-lemon-limon-100-gr"),
        product(
          147,
          "beztyutyunova-sumish-swipe-melon-blueberry-dinya-chorniczya-50-gr"
        ),
        product(
          153,
          "beztyutyunova-sumish-swipe-pineapple-mango-ananas-mango-50-gr"
        ),
        product(
          130,
          "beztyutyunova-sumish-swipe-grape-limeade-vinogradnij-limonad-50-gr"
        )
      ],
      fill: FILL.swipe
    }
  },
  pod: {
    kyiv: {
      products: [
        product(2364, "pod-sistema-vaporesso-eco-nano-2-night-dark"),
        product(2355, "pod-sistema-elf-bar-elfx-bilij"),
        product(2365, "pod-sistema-vaporesso-eco-nano-2-sunkissed-amber"),
        product(2360, "pod-sistema-lost-vape-galaxy-s360-ignite"),
        product(2366, "pod-sistema-vaporesso-eco-nano-2-sky-blue"),
        product(2356, "pod-sistema-elf-bar-elfx-rozhevij"),
        product(2367, "pod-sistema-vaporesso-eco-nano-2-pristine-white"),
        product(2361, "pod-sistema-lost-vape-galaxy-s360-mystic"),
        product(2368, "pod-sistema-vaporesso-eco-nano-2-mistic-purple"),
        product(2369, "pod-sistema-vaporesso-eco-nano-2-misty-green")
      ],
      fill: FILL.pod
    },
    kharkiv: {
      products: [
        product(2356, "pod-sistema-elf-bar-elfx-rozhevij"),
        product(2368, "pod-sistema-vaporesso-eco-nano-2-mistic-purple"),
        product(2362, "pod-sistema-lost-vape-galaxy-t360-lava"),
        product(2369, "pod-sistema-vaporesso-eco-nano-2-misty-green"),
        product(2357, "pod-sistema-elf-bar-elfx-sinij"),
        product(2370, "pod-sistema-vaporesso-eco-nano-2-cali-blue"),
        product(2363, "pod-sistema-lost-vape-galaxy-t360-ocean"),
        product(2371, "pod-sistema-vaporesso-eco-nano-2-blossom-pink"),
        product(2372, "pod-sistema-vaporesso-eco-nano-pro-coffee-brown"),
        product(2367, "pod-sistema-vaporesso-eco-nano-2-pristine-white")
      ],
      fill: FILL.pod
    },
    odesa: {
      products: [
        product(2371, "pod-sistema-vaporesso-eco-nano-2-blossom-pink"),
        product(2360, "pod-sistema-lost-vape-galaxy-s360-ignite"),
        product(2372, "pod-sistema-vaporesso-eco-nano-pro-coffee-brown"),
        product(2358, "pod-sistema-elf-bar-elfx-fioletovij"),
        product(2373, "pod-sistema-vaporesso-eco-nano-pro-coral-red"),
        product(2361, "pod-sistema-lost-vape-galaxy-s360-mystic"),
        product(2374, "pod-sistema-vaporesso-eco-nano-pro-emerald-green"),
        product(2375, "pod-sistema-vaporesso-eco-nano-pro-gunmetal"),
        product(2370, "pod-sistema-vaporesso-eco-nano-2-cali-blue"),
        product(2357, "pod-sistema-elf-bar-elfx-sinij")
      ],
      fill: FILL.pod
    },
    dnipro: {
      products: [
        product(2362, "pod-sistema-lost-vape-galaxy-t360-lava"),
        product(2375, "pod-sistema-vaporesso-eco-nano-pro-gunmetal"),
        product(2359, "pod-sistema-elf-bar-elfx-chornij"),
        product(2376, "pod-sistema-vaporesso-eco-nano-pro-ocean-blue"),
        product(2363, "pod-sistema-lost-vape-galaxy-t360-ocean"),
        product(2377, "pod-sistema-vaporesso-eco-nano-pro-sakura-pink"),
        product(2378, "pod-sistema-vaporesso-eco-nano-pro-silver"),
        product(2373, "pod-sistema-vaporesso-eco-nano-pro-coral-red"),
        product(2358, "pod-sistema-elf-bar-elfx-fioletovij"),
        product(2374, "pod-sistema-vaporesso-eco-nano-pro-emerald-green")
      ],
      fill: FILL.pod
    },
    lviv: {
      products: [
        product(2378, "pod-sistema-vaporesso-eco-nano-pro-silver"),
        product(2355, "pod-sistema-elf-bar-elfx-bilij"),
        product(2364, "pod-sistema-vaporesso-eco-nano-2-night-dark"),
        product(2361, "pod-sistema-lost-vape-galaxy-s360-mystic"),
        product(2365, "pod-sistema-vaporesso-eco-nano-2-sunkissed-amber"),
        product(2366, "pod-sistema-vaporesso-eco-nano-2-sky-blue"),
        product(2376, "pod-sistema-vaporesso-eco-nano-pro-ocean-blue"),
        product(2359, "pod-sistema-elf-bar-elfx-chornij"),
        product(2377, "pod-sistema-vaporesso-eco-nano-pro-sakura-pink"),
        product(2360, "pod-sistema-lost-vape-galaxy-s360-ignite")
      ],
      fill: FILL.pod
    }
  }
};

const condition = ({ field, operator, value }: SelectionCondition) =>
  field
    .split(".")
    .reduceRight<ListFilters>((inner, key) => ({ [key]: inner }), {
      [operator]: value
    });

export interface SelectionFilters {
  ids: number[];
  picked: ListFilters | null;
  fill: ListFilters | null;
  sort: string[];
}

export const selectionFilters = (
  { products, fill, fillSort = "popular" }: LandingSelection,
  base: ListFilters
): SelectionFilters => {
  const ids = products.map(({ id }) => id);
  const shared: ListFilters[] = [base, { numberOf: { gt: 0 } }];
  return {
    ids,
    picked: ids.length ? { and: [...shared, { odId: { in: ids } }] } : null,
    fill: fill?.length
      ? {
          and: [
            ...shared,
            { numberOf: { gte: FILL_MIN_UNITS } },
            ...fill.map(condition),
            ...(ids.length ? [{ odId: { notIn: ids } }] : [])
          ]
        }
      : null,
    sort: sortFields(fillSort)
  };
};

export const selectionCountFilters = ({ picked, fill }: SelectionFilters) => {
  const parts = [picked, fill].filter(Boolean) as ListFilters[];
  return parts.length === 1 ? parts[0] : { or: parts };
};

type SelectionProduct = { attributes: { odId: number } };

// The listed products in their order, then the fill-up up to the list's own size; never the section's listing.
export const orderSelection = <P extends SelectionProduct>(
  ids: readonly number[],
  picked: P[] = [],
  fill: P[] = []
) => {
  const size = ids.length
    ? Math.min(ids.length, SELECTION_SIZE)
    : SELECTION_SIZE;
  const rank = new Map(ids.map((id, index) => [id, index]));
  const listed = picked
    .filter((product) => rank.has(product.attributes.odId))
    .sort(
      (a, b) => rank.get(a.attributes.odId)! - rank.get(b.attributes.odId)!
    );
  const seen = new Set(listed.map(({ attributes }) => attributes.odId));
  return [
    ...listed,
    ...fill.filter(({ attributes }) => !seen.has(attributes.odId))
  ].slice(0, size);
};
