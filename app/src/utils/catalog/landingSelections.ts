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

export type SelectionSectionKey = "hookah" | "swipe" | "pod" | "bong" | "coal";

const product = (id: number, name: string) => ({ id, name });

// A sold-out pick gives its place only to a product the selection's text still describes.
const brands = (...slugs: string[]): SelectionCondition[] => [
  { field: "brand.slug", operator: "in", value: slugs }
];
const packs = (...ids: number[]): SelectionCondition[] => [
  { field: "odId", operator: "in", value: ids }
];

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
      fill: brands("aroma", "gramm", "hornet", "karma", "totem", "yahya")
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
      fill: brands("aroma", "gramm", "hornet", "karma", "tiaga", "yahya")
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
      fill: brands("aroma", "hornet", "karma", "tiaga", "totem", "yahya")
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
      fill: brands("aroma", "gramm", "hornet", "karma", "yahya")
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
      fill: brands("aroma", "gipsy", "hornet", "karma", "tiaga", "yahya")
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
      fill: packs(
        1415,
        1401,
        1398,
        1390,
        1384,
        1382,
        1371,
        1360,
        1355,
        720,
        712,
        706,
        699,
        698,
        697,
        694,
        692,
        688,
        164,
        163,
        161,
        152,
        150,
        146,
        142,
        141,
        137,
        133
      )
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
      fill: packs(
        2293,
        2290,
        2285,
        1414,
        1402,
        1383,
        1377,
        1374,
        1373,
        1367,
        1366,
        1359,
        721,
        717,
        711,
        709,
        700,
        697,
        685,
        679,
        335,
        162,
        157,
        138,
        134,
        131,
        128
      )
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
      fill: packs(
        2298,
        2296,
        1410,
        1405,
        1395,
        1393,
        1392,
        1389,
        1372,
        1367,
        1359,
        718,
        713,
        705,
        701,
        698,
        695,
        693,
        670,
        669,
        161,
        156,
        155,
        153,
        151,
        150,
        145,
        138
      )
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
      fill: packs(
        2282,
        1411,
        1399,
        1393,
        1387,
        1385,
        1376,
        1373,
        1358,
        1357,
        713,
        711,
        707,
        704,
        701,
        690,
        686,
        670,
        669,
        154,
        153,
        143,
        135,
        134,
        130,
        128,
        126
      )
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
      fill: packs(
        2287,
        1415,
        1409,
        1397,
        1389,
        1384,
        1379,
        1361,
        1358,
        719,
        718,
        716,
        703,
        696,
        692,
        689,
        686,
        164,
        163,
        160,
        158,
        151,
        144,
        142,
        135,
        132
      )
    }
  },
  pod: {
    kyiv: {
      products: [
        product(2364, "pod-sistema-vaporesso-eco-nano-2-night-dark"),
        product(2365, "pod-sistema-vaporesso-eco-nano-2-sunkissed-amber"),
        product(2366, "pod-sistema-vaporesso-eco-nano-2-sky-blue"),
        product(2367, "pod-sistema-vaporesso-eco-nano-2-pristine-white"),
        product(2368, "pod-sistema-vaporesso-eco-nano-2-mistic-purple"),
        product(2356, "pod-sistema-elf-bar-elfx-rozhevij"),
        product(2371, "pod-sistema-vaporesso-eco-nano-2-blossom-pink"),
        product(2369, "pod-sistema-vaporesso-eco-nano-2-misty-green"),
        product(2373, "pod-sistema-vaporesso-eco-nano-pro-coral-red"),
        product(2363, "pod-sistema-lost-vape-galaxy-t360-ocean")
      ]
    },
    kharkiv: {
      products: [
        product(2374, "pod-sistema-vaporesso-eco-nano-pro-emerald-green"),
        product(2372, "pod-sistema-vaporesso-eco-nano-pro-coffee-brown"),
        product(2375, "pod-sistema-vaporesso-eco-nano-pro-gunmetal"),
        product(2376, "pod-sistema-vaporesso-eco-nano-pro-ocean-blue"),
        product(2378, "pod-sistema-vaporesso-eco-nano-pro-silver"),
        product(2363, "pod-sistema-lost-vape-galaxy-t360-ocean"),
        product(2367, "pod-sistema-vaporesso-eco-nano-2-pristine-white"),
        product(2355, "pod-sistema-elf-bar-elfx-bilij"),
        product(2377, "pod-sistema-vaporesso-eco-nano-pro-sakura-pink"),
        product(2357, "pod-sistema-elf-bar-elfx-sinij")
      ]
    },
    lviv: {
      products: [
        product(2359, "pod-sistema-elf-bar-elfx-chornij"),
        product(2358, "pod-sistema-elf-bar-elfx-fioletovij"),
        product(2355, "pod-sistema-elf-bar-elfx-bilij"),
        product(2356, "pod-sistema-elf-bar-elfx-rozhevij"),
        product(2357, "pod-sistema-elf-bar-elfx-sinij"),
        product(2368, "pod-sistema-vaporesso-eco-nano-2-mistic-purple"),
        product(2365, "pod-sistema-vaporesso-eco-nano-2-sunkissed-amber"),
        product(2360, "pod-sistema-lost-vape-galaxy-s360-ignite"),
        product(2376, "pod-sistema-vaporesso-eco-nano-pro-ocean-blue"),
        product(2370, "pod-sistema-vaporesso-eco-nano-2-cali-blue")
      ]
    },
    odesa: {
      products: [
        product(2363, "pod-sistema-lost-vape-galaxy-t360-ocean"),
        product(2362, "pod-sistema-lost-vape-galaxy-t360-lava"),
        product(2370, "pod-sistema-vaporesso-eco-nano-2-cali-blue"),
        product(2371, "pod-sistema-vaporesso-eco-nano-2-blossom-pink"),
        product(2377, "pod-sistema-vaporesso-eco-nano-pro-sakura-pink"),
        product(2375, "pod-sistema-vaporesso-eco-nano-pro-gunmetal"),
        product(2358, "pod-sistema-elf-bar-elfx-fioletovij"),
        product(2359, "pod-sistema-elf-bar-elfx-chornij"),
        product(2361, "pod-sistema-lost-vape-galaxy-s360-mystic"),
        product(2372, "pod-sistema-vaporesso-eco-nano-pro-coffee-brown")
      ]
    },
    dnipro: {
      products: [
        product(2361, "pod-sistema-lost-vape-galaxy-s360-mystic"),
        product(2360, "pod-sistema-lost-vape-galaxy-s360-ignite"),
        product(2373, "pod-sistema-vaporesso-eco-nano-pro-coral-red"),
        product(2369, "pod-sistema-vaporesso-eco-nano-2-misty-green"),
        product(2378, "pod-sistema-vaporesso-eco-nano-pro-silver"),
        product(2364, "pod-sistema-vaporesso-eco-nano-2-night-dark"),
        product(2362, "pod-sistema-lost-vape-galaxy-t360-lava"),
        product(2366, "pod-sistema-vaporesso-eco-nano-2-sky-blue"),
        product(2371, "pod-sistema-vaporesso-eco-nano-2-blossom-pink"),
        product(2358, "pod-sistema-elf-bar-elfx-fioletovij")
      ]
    }
  },
  bong: {
    kyiv: {
      products: [
        product(2018, "bong-sklyanij-mistiq-10-sm-20-mm"),
        product(2030, "bong-sklyanij-mistiq-14-sm-22-mm"),
        product(2050, "bong-silikonovij-champ-high-mini-skull-15-sm"),
        product(
          2029,
          "bong-sklyanij-amsterdam-limited-edition-mixed-bubbler-16-sm-50-mm-shlif-14-5-mm"
        ),
        product(2017, "bong-sklyanij-mistiq-25-sm-39-mm-shlif-18-8-mm"),
        product(2020, "bong-sklyanij-amsterdam-30-sm-40-mm-shlif-18-8-mm"),
        product(1864, "bong-sklyanij-mistiq-48-sm-35-mm-shlif-18-8-mm"),
        product(2015, "bong-sklyanij-mistiq-35-sm-40-mm-shlif-18-8-mm"),
        product(1865, "bong-akrilovij-amsterdam-grip-bong-32-sm-shlif-10-mm"),
        product(
          2044,
          "bong-sklyanij-boost-pro-beaker-44-sm-50-mm-shlif-18-8-mm"
        )
      ]
    },
    kharkiv: {
      products: [
        product(2024, "bong-sklyanij-tribal-tattoo-60-sm-50-mm-shlif-18-8-mm"),
        product(2046, "bong-sklyanij-boost-pro-50-sm-47-mm-shlif-18-8-mm"),
        product(2033, "bong-sklyanij-boost-cane-ice-49-sm-50-mm-shlif-18-8-mm"),
        product(2009, "bong-sklyanij-mistiq-48-sm-26-mm-shlif-18-8-mm"),
        product(2045, "bong-akrilovij-mistiq-31-sm-24-mm"),
        product(2025, "bong-sklyanij-mistiq-21-sm-38-mm-shlif-14-5-mm"),
        product(2040, "bong-akrilovij-mistiq-20-sm-25-mm"),
        product(2055, "bong-sklyanij-leaf-beaker-35-sm-40-mm-shlif-14-5-mm"),
        product(2012, "bong-sklyanij-mistiq-35-sm-35-mm-shlif-18-8-mm"),
        product(
          2042,
          "bong-sklyanij-grace-glass-limited-edition-black-barrel-bong-42-sm-55-mm-shlif-18-8-mm"
        )
      ]
    },
    lviv: {
      products: [
        product(2055, "bong-sklyanij-leaf-beaker-35-sm-40-mm-shlif-14-5-mm"),
        product(
          2037,
          "bong-sklyanij-rasta-hangover-multi-leaf-35-sm-40-mm-shlif-14-5-mm"
        ),
        product(2028, "bong-sklyanij-rasta-hangover-33-sm-35-mm-shlif-14-5-mm"),
        product(2014, "bong-sklyanij-mistiq-35-sm-41-mm-shlif-14-5-mm"),
        product(
          2047,
          "bong-sklyanij-grace-glass-striped-series-red-42-sm-50-mm-shlif-29-2-mm"
        ),
        product(2022, "bong-sklyanij-mistiq-35-sm-100-mm-shlif-18-8-mm"),
        product(2018, "bong-sklyanij-mistiq-10-sm-20-mm"),
        product(2026, "bong-sklyanij-rasta-lion-35-sm-36-mm-shlif-14-5-mm"),
        product(2013, "bong-sklyanij-mistiq-35-sm-20-mm-shlif-14-5-mm"),
        product(2034, "bong-akrilovij-mistiq-20-5-sm-25-mm")
      ]
    },
    odesa: {
      products: [
        product(2045, "bong-akrilovij-mistiq-31-sm-24-mm"),
        product(2040, "bong-akrilovij-mistiq-20-sm-25-mm"),
        product(2038, "bong-akrilovij-amsterdam-grip-bong-20-sm-shlif-10-mm"),
        product(1865, "bong-akrilovij-amsterdam-grip-bong-32-sm-shlif-10-mm"),
        product(
          2350,
          "bong-sklyanij-grace-glass-purple-mushroom-percolator-36-sm-65-mm-shlif-18-8-mm"
        ),
        product(
          2021,
          "bong-sklyanij-rasta-hangover-multi-leaf-26-sm-32-mm-shlif-14-5-mm"
        ),
        product(
          2041,
          "bong-sklyanij-boost-pro-straight-black-55-sm-50-mm-shlif-29-2-mm"
        ),
        product(
          2351,
          "bong-sklyanij-grace-glass-spaceship-alien-bong-blue-18-sm-70-25-mm-shlif-18-8-mm"
        ),
        product(2013, "bong-sklyanij-mistiq-35-sm-20-mm-shlif-14-5-mm"),
        product(
          2023,
          "bong-sklyanij-green-xxx-amsterdam-leaf-45-sm-50-mm-shlif-18-8-mm"
        )
      ]
    },
    dnipro: {
      products: [
        product(
          2350,
          "bong-sklyanij-grace-glass-purple-mushroom-percolator-36-sm-65-mm-shlif-18-8-mm"
        ),
        product(
          2053,
          "bong-sklyanij-grace-glass-black-triple-tree-arm-percolator-40-sm-50-mm-shlif-29-2-18-8-mm"
        ),
        product(
          2054,
          "bong-sklyanij-leaf-jhari-beaker-45-sm-50-mm-shlif-18-8-mm"
        ),
        product(2039, "bong-sklyanij-boost-bouncer-41-sm-50-mm-shlif-18-8-mm"),
        product(2008, "bong-sklyanij-mistiq-25-sm-23-mm-shlif-14-5-mm"),
        product(2031, "bong-sklyanij-boost-cane-45-sm-45-mm-shlif-18-8-mm"),
        product(2010, "bong-sklyanij-mistiq-25-sm-24-mm-shlif-14-5-mm"),
        product(
          2049,
          "bong-sklyanij-leaf-green-line-39-sm-40-mm-shlif-14-5-mm"
        ),
        product(2022, "bong-sklyanij-mistiq-35-sm-100-mm-shlif-18-8-mm"),
        product(2046, "bong-sklyanij-boost-pro-50-sm-47-mm-shlif-18-8-mm")
      ]
    }
  },
  coal: {
    kyiv: {
      products: [
        product(
          1557,
          "vugillya-kokosove-avalon-mercy-dlya-kalauda-segmenti-1-kg-72-sht"
        ),
        product(
          255,
          "vugillya-kokosove-dlya-kalyanu-coco-yahya-elegance-king-calaud-1kg"
        ),
        product(1562, "vugillya-kokosove-panda-cube-xl-25-mm-1-kg-72-sht"),
        product(1559, "vugillya-kokosove-cocobration-27-mm-6-sht"),
        product(
          257,
          "vugillya-kokosove-dlya-kalyanu-coco-yahya-asseel-bez-up-1kg"
        ),
        product(264, "vugillya-kokosove-dlya-kalyanu-coco-yahya-asseel-0-5-kg"),
        product(1554, "vugillya-gorihove-mind-horeca-25-mm-1-kg-72-sht"),
        product(265, "vugillya-kokosove-dlya-kalyana-gorilla-2-5h2-5-1kg")
      ]
    },
    kharkiv: {
      products: [
        product(1554, "vugillya-gorihove-mind-horeca-25-mm-1-kg-72-sht"),
        product(1561, "vugillya-kokosove-cocotime-25-mm-1-kg-72-sht"),
        product(1555, "vugillya-kokosove-avalon-25-mm-1-kg-72-sht-u-korobczi"),
        product(1558, "vugillya-kokosove-cocobration-26-mm-6-sht"),
        product(265, "vugillya-kokosove-dlya-kalyana-gorilla-2-5h2-5-1kg"),
        product(
          1560,
          "vugillya-kokosove-cocobration-premium-26-mm-1-kg-64-sht"
        ),
        product(1562, "vugillya-kokosove-panda-cube-xl-25-mm-1-kg-72-sht"),
        product(
          1557,
          "vugillya-kokosove-avalon-mercy-dlya-kalauda-segmenti-1-kg-72-sht"
        )
      ]
    },
    lviv: {
      products: [
        product(1558, "vugillya-kokosove-cocobration-26-mm-6-sht"),
        product(1559, "vugillya-kokosove-cocobration-27-mm-6-sht"),
        product(264, "vugillya-kokosove-dlya-kalyanu-coco-yahya-asseel-0-5-kg"),
        product(265, "vugillya-kokosove-dlya-kalyana-gorilla-2-5h2-5-1kg"),
        product(1555, "vugillya-kokosove-avalon-25-mm-1-kg-72-sht-u-korobczi"),
        product(260, "vugillya-dlya-kalyanu-coco-yahya-elegance-1kg"),
        product(274, "gorihove-vugillya-gresco-1-kg-v-korobczi"),
        product(
          1557,
          "vugillya-kokosove-avalon-mercy-dlya-kalauda-segmenti-1-kg-72-sht"
        )
      ]
    },
    odesa: {
      products: [
        product(
          1560,
          "vugillya-kokosove-cocobration-premium-26-mm-1-kg-64-sht"
        ),
        product(
          257,
          "vugillya-kokosove-dlya-kalyanu-coco-yahya-asseel-bez-up-1kg"
        ),
        product(260, "vugillya-dlya-kalyanu-coco-yahya-elegance-1kg"),
        product(274, "gorihove-vugillya-gresco-1-kg-v-korobczi"),
        product(1559, "vugillya-kokosove-cocobration-27-mm-6-sht"),
        product(
          255,
          "vugillya-kokosove-dlya-kalyanu-coco-yahya-elegance-king-calaud-1kg"
        ),
        product(1558, "vugillya-kokosove-cocobration-26-mm-6-sht"),
        product(1562, "vugillya-kokosove-panda-cube-xl-25-mm-1-kg-72-sht")
      ]
    },
    dnipro: {
      products: [
        product(265, "vugillya-kokosove-dlya-kalyana-gorilla-2-5h2-5-1kg"),
        product(274, "gorihove-vugillya-gresco-1-kg-v-korobczi"),
        product(260, "vugillya-dlya-kalyanu-coco-yahya-elegance-1kg"),
        product(1554, "vugillya-gorihove-mind-horeca-25-mm-1-kg-72-sht"),
        product(
          257,
          "vugillya-kokosove-dlya-kalyanu-coco-yahya-asseel-bez-up-1kg"
        ),
        product(1555, "vugillya-kokosove-avalon-25-mm-1-kg-72-sht-u-korobczi"),
        product(1561, "vugillya-kokosove-cocotime-25-mm-1-kg-72-sht"),
        product(
          255,
          "vugillya-kokosove-dlya-kalyanu-coco-yahya-elegance-king-calaud-1kg"
        )
      ]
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
