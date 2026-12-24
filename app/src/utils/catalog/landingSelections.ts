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
const byId = (...ids: number[]): SelectionCondition[] => [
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
    },
    zaporizhzhia: {
      products: [
        product(940, "kalyan-hornet-tube-chornij"),
        product(915, "kalyan-hornet-capsule-chornij"),
        product(935, "kalyan-hornet-trophy-chornij"),
        product(938, "kalyan-hornet-tube-bilij"),
        product(913, "kalyan-hornet-capsule-bilij"),
        product(936, "kalyan-hornet-trophy-sribnij"),
        product(939, "kalyan-hornet-tube-chervonij"),
        product(914, "kalyan-hornet-capsule-chervonij"),
        product(937, "kalyan-hornet-trophy-zolotij"),
        product(941, "kalyan-hornet-tube-sinij"),
        product(917, "kalyan-hornet-capsule-sinij"),
        product(916, "kalyan-hornet-capsule-fioletovij")
      ],
      fill: byId(919, 920, 918, 934)
    },
    vinnytsia: {
      products: [
        product(587, "shahta-kalyanu-gramm-solo-black"),
        product(288, "shahta-kalyanu-gramm-era-alien"),
        product(589, "shahta-kalyanu-gramm-solo-blue"),
        product(289, "shahta-kalyanu-gramm-era-andromeda"),
        product(590, "shahta-kalyanu-gramm-solo-green"),
        product(290, "shahta-kalyanu-gramm-era-dead-space"),
        product(588, "shahta-kalyanu-gramm-solo-red"),
        product(291, "shahta-kalyanu-gramm-era-voyager"),
        product(586, "shahta-kalyanu-gramm-solo-silver"),
        product(292, "shahta-kalyanu-gramm-era-stellar-wind"),
        product(191, "kal-ya-n-gramm-solo-chornij"),
        product(293, "shahta-kalyanu-gramm-era-big-bang")
      ],
      fill: byId(190, 294, 295, 287)
    },
    zhytomyr: {
      products: [
        product(922, "kalyan-hornet-flash-fioletovij"),
        product(926, "kalyan-hornet-m490-bilij"),
        product(928, "kalyan-hornet-max-chervonij"),
        product(918, "kalyan-hornet-eco-01"),
        product(923, "kalyan-hornet-flash-sinij"),
        product(927, "kalyan-hornet-m490-chornij"),
        product(929, "kalyan-hornet-max-chornij"),
        product(924, "kalyan-hornet-flash-zhovtij"),
        product(930, "kalyan-hornet-max-fioletovij"),
        product(931, "kalyan-hornet-max-zelenij"),
        product(234, "kalyan-yahya-stick"),
        product(2230, "kalyan-yahya-stick-full-version")
      ],
      fill: byId(919, 920, 935, 936, 937)
    },
    khmelnytskyi: {
      products: [
        product(752, "shahta-kalyanu-aroma-charlie-mini-chornij"),
        product(750, "shahta-kalyanu-aroma-charlie-chornij"),
        product(751, "shahta-kalyanu-aroma-charlie-mini-bilij"),
        product(749, "shahta-kalyanu-aroma-charlie-bilij"),
        product(784, "shahta-kalyanu-aroma-yankee-mini-chornij"),
        product(782, "shahta-kalyanu-aroma-yankee-chornij"),
        product(785, "shahta-kalyanu-aroma-yankee-mini-bilij"),
        product(783, "shahta-kalyanu-aroma-yankee-bilij"),
        product(741, "shahta-kalyanu-aroma-x-ray-mini-chornij"),
        product(781, "shahta-kalyanu-aroma-x-ray-chornij"),
        product(742, "shahta-kalyanu-aroma-x-ray-mini-bilij"),
        product(780, "shahta-kalyanu-aroma-x-ray-bilij")
      ],
      fill: byId(800, 802, 803, 804)
    },
    poltava: {
      products: [
        product(808, "shahta-kalyanu-tiaga-iris-chornij"),
        product(587, "shahta-kalyanu-gramm-solo-black"),
        product(811, "shahta-kalyanu-tiaga-iris-sinij"),
        product(589, "shahta-kalyanu-gramm-solo-blue"),
        product(814, "shahta-kalyanu-tiaga-iris-zelenij"),
        product(590, "shahta-kalyanu-gramm-solo-green"),
        product(809, "shahta-kalyanu-tiaga-iris-bordovij"),
        product(588, "shahta-kalyanu-gramm-solo-red"),
        product(810, "shahta-kalyanu-tiaga-iris-sirij"),
        product(586, "shahta-kalyanu-gramm-solo-silver"),
        product(813, "shahta-kalyanu-tiaga-iris-buzkovij"),
        product(812, "shahta-kalyanu-tiaga-iris-rozhevij")
      ],
      fill: byId(817, 818, 816, 815)
    },
    cherkasy: {
      products: [
        product(644, "shahta-kalyanu-karma-1-1-black"),
        product(647, "shahta-kalyanu-karma-1-2-black"),
        product(648, "shahta-kalyanu-karma-3-0-black"),
        product(656, "shahta-kalyanu-karma-3-1-black"),
        product(660, "shahta-kalyanu-karma-3-2-black"),
        product(663, "shahta-kalyanu-karma-3-3-black"),
        product(643, "shahta-kalyanu-karma-1-1-brown"),
        product(646, "shahta-kalyanu-karma-1-2-brown"),
        product(649, "shahta-kalyanu-karma-3-0-brown"),
        product(655, "shahta-kalyanu-karma-3-1-brown"),
        product(662, "shahta-kalyanu-karma-3-2-yellow"),
        product(667, "shahta-kalyanu-karma-3-3-brown")
      ],
      fill: byId(642, 645, 654, 657, 664, 665, 666)
    },
    rivne: {
      products: [
        product(892, "kalyan-totem-monolit-micra-space-black"),
        product(222, "kalyan-yahya-skull-sinij"),
        product(739, "shahta-kalyanu-aroma-mini-chornij"),
        product(891, "kalyan-totem-monolit-micra-silver-shine"),
        product(934, "kalyan-hornet-tower-mini"),
        product(740, "shahta-kalyanu-aroma-mini-bilij"),
        product(887, "kalyan-totem-monolit-micra-orange-acid"),
        product(225, "kalyan-yahya-skull-chervonij"),
        product(882, "kalyan-totem-monolit-micra-green-acid"),
        product(752, "shahta-kalyanu-aroma-charlie-mini-chornij"),
        product(881, "kalyan-totem-monolit-micra-emerald-green"),
        product(751, "shahta-kalyanu-aroma-charlie-mini-bilij")
      ],
      fill: byId(879, 244, 245, 204)
    },
    "ivano-frankivsk": {
      products: [
        product(208, "kal-ya-n-yahya-spray-chornij"),
        product(726, "shahta-kalyanu-aroma-mike-zolotij"),
        product(631, "shahta-kalyanu-karma-0-0-yellow"),
        product(2224, "shahta-kalyanu-embery-equal-chameleon"),
        product(2228, "kalyan-embery-minimono-3-1-silver-origami"),
        product(1333, "totem-monolit-optima-ocean-blue-4583348563"),
        product(1449, "hookah-sleek-black-4583349487"),
        product(1419, "hookah-aurora-green-4583349146"),
        product(1339, "amotion-valve-am23-4583348425"),
        product(1337, "adalya-l-steel-safir-rana-4583346950")
      ],
      fill: byId(2227, 2226, 2225)
    },
    ternopil: {
      products: [
        product(767, "shahta-kalyanu-aroma-lima-chervonij"),
        product(624, "shahta-kalyana-karma-3-0-mini-line"),
        product(1336, "totem-monolit-optima-violet-space-4583348549"),
        product(1437, "hookah-honeycomb-blue-4583349524"),
        product(2228, "kalyan-embery-minimono-3-1-silver-origami"),
        product(1428, "hookah-bmw-x5-yellow-4583349480"),
        product(285, "shahta-kalyanu-gramm-eco-mini-fioletovij"),
        product(1341, "amotion-valve-mz54-4583348413"),
        product(2227, "shahta-kalyanu-embery-equal-color-black-silver"),
        product(1422, "hookah-black-flash-bang-blue-4583349465")
      ],
      fill: byId(2226, 2225, 2224)
    },
    lutsk: {
      products: [
        product(
          1347,
          "adalya-ath-t-brass-ba-collection-with-pak-base-hurrem-stem-4583346979"
        ),
        product(1291, "amotion-futr-cobalt-4583348417"),
        product(1351, "moze-sphere-shiny-calisto-4583349359"),
        product(597, "kalyan-yahya-elegance-ss-01"),
        product(1436, "hookah-futr-purple-4583349457"),
        product(1353, "adalya-t-brass-yakut-buhari-4583346978"),
        product(1447, "hookah-revolt-flame-blue-4583349496"),
        product(641, "shahta-kalyanu-karma-0-1-black"),
        product(294, "shahta-kalyanu-gramm-era-proxima-centauri"),
        product(1417, "aroma-zulu-poly-black-4583349181")
      ],
      fill: byId(2232, 791, 787, 788, 789, 790)
    },
    uzhhorod: {
      products: [
        product(285, "shahta-kalyanu-gramm-eco-mini-fioletovij"),
        product(283, "shahta-kalyanu-gramm-eco-mini-svitle-derevo"),
        product(728, "shahta-kalyanu-aroma-mike-fioletovij"),
        product(897, "shahta-kalyanu-totem-monolit-ultra-wood-pure"),
        product(819, "shahta-kalyanu-tiaga-astra-crystal-sinij"),
        product(625, "kalyan-karma-3-0-walnut"),
        product(632, "shahta-kalyanu-karma-0-0-red"),
        product(1338, "adalya-l-steel-yakut-dora-4583346966"),
        product(1354, "storm-hookah-rocket-clear-4583349389"),
        product(654, "shahta-kalyanu-karma-3-1-green")
      ],
      fill: byId(2218, 896)
    },
    chernivtsi: {
      products: [
        product(631, "shahta-kalyanu-karma-0-0-yellow"),
        product(2314, "shahta-kalyanu-karma-1-1-walnut"),
        product(728, "shahta-kalyanu-aroma-mike-fioletovij"),
        product(
          1346,
          "adalya-ath-t-brass-ba-collection-with-oniks-base-hurrem-stem-4583346954"
        ),
        product(1299, "amotion-pedal-rx-slate-4583349261"),
        product(1331, "totem-monolit-optima-cooper-4583348546"),
        product(1293, "amotion-futr-sky-4583348418"),
        product(1308, "moze-tradi-l-silver-4583349362"),
        product(1330, "totem-monolit-optima-chocolate-4583348551"),
        product(1314, "storm-mini-dark-crystal-glass-92c-clear-4583349314")
      ],
      fill: byId(737, 736, 732, 733, 734, 735)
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
      fill: byId(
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
      fill: byId(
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
      fill: byId(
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
      fill: byId(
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
      fill: byId(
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
    },
    zaporizhzhia: {
      products: [
        product(
          2301,
          "beztyutyunova-sumish-swipe-ginger-lemonade-imbirnij-limonad-50-gr"
        ),
        product(
          2303,
          "beznikotinova-sumish-swipe-ginger-lemonade-imbirnij-limonad-100-gr"
        ),
        product(2305, "beztyutyunova-sumish-swipe-ginger-lemonade-250-g"),
        product(
          163,
          "beztyutyunova-sumish-swipe-pink-lemonade-rozhevij-limonad-50-gr"
        ),
        product(
          706,
          "beznikotinova-sumish-swipe-pink-lemonade-pink-lemonejd-100-gr"
        ),
        product(1397, "beztyutyunova-sumish-swipe-pink-lemonade-250-g"),
        product(
          130,
          "beztyutyunova-sumish-swipe-grape-limeade-vinogradnij-limonad-50-gr"
        ),
        product(
          686,
          "beznikotinova-sumish-swipe-grape-limeade-grejp-lajmejd-100-gr"
        ),
        product(1361, "beztyutyunova-sumish-swipe-grape-limeade-250-g"),
        product(157, "beztyutyunova-sumish-swipe-lime-crush-lajm-50-gr"),
        product(691, "beznikotinova-sumish-swipe-lime-crush-lajm-krash-100-gr"),
        product(1377, "beztyutyunova-sumish-swipe-lime-crush-250-g")
      ],
      fill: byId(142, 688, 1379, 135, 701, 1389)
    },
    vinnytsia: {
      products: [
        product(
          2287,
          "beztyutyunova-sumish-swipe-zhushenka-zgushhene-moloko-50-gr"
        ),
        product(
          674,
          "beznikotinova-sumish-swipe-apple-tart-yabluko-tart-100-gr"
        ),
        product(1411, "beztyutyunova-sumish-swipe-apple-tart-250-g"),
        product(
          2283,
          "beztyutyunova-sumish-swipe-pumpkin-pie-garbuzovij-pirig-50-gr"
        ),
        product(
          722,
          "beznikotinova-sumish-swipe-pumpkin-pie-garbuz-pirig-100-gr"
        ),
        product(1364, "beztyutyunova-sumish-swipe-pumpkin-pie-250-g"),
        product(159, "beztyutyunova-sumish-swipe-tira-mi-su-tiramisu-50-gr"),
        product(714, "beznikotinova-sumish-swipe-tiramisu-tiramisu-100-gr"),
        product(1399, "beztyutyunova-sumish-swipe-tiramisu-250-g"),
        product(
          127,
          "beztyutyunova-sumish-swipe-banana-jelly-bananove-zhele-50-gr"
        ),
        product(
          676,
          "beznikotinova-sumish-swipe-banana-jelly-banana-dzhelli-100-gr"
        ),
        product(1356, "beztyutyunova-sumish-swipe-banana-jelly-250-g")
      ],
      fill: byId(716, 1369, 133, 698, 1395)
    },
    zhytomyr: {
      products: [
        product(140, "beztyutyunova-sumish-swipe-blueberry-chorniczya-50-gr"),
        product(668, "beznikotinova-sumish-swipe-blueberry-chorniczya-100-gr"),
        product(1406, "beztyutyunova-sumish-swipe-blueberry-250-g"),
        product(137, "beztyutyunova-sumish-swipe-raspberry-malina-50-gr"),
        product(720, "beznikotinova-sumish-swipe-raspberry-malina-100-gr"),
        product(1381, "beztyutyunova-sumish-swipe-raspberry-250-g"),
        product(141, "beztyutyunova-sumish-swipe-currant-smorodina-50-gr"),
        product(682, "beznikotinova-sumish-swipe-currant-smorodina-100-gr"),
        product(1398, "beztyutyunova-sumish-swipe-currant-250-g"),
        product(138, "beztyutyunova-sumish-swipe-strawberry-poluniczya-50-gr"),
        product(711, "beznikotinova-sumish-swipe-strawberry-poluniczya-100-gr"),
        product(1393, "beztyutyunova-sumish-swipe-strawberry-250-g")
      ],
      fill: byId(160, 712, 1415, 1414, 2300, 678, 1416)
    },
    khmelnytskyi: {
      products: [
        product(
          2288,
          "beztyutyunova-sumish-swipe-green-apple-zelene-yabluko-50-gr"
        ),
        product(
          687,
          "beznikotinova-sumish-swipe-green-apple-zelene-yabluko-100-gr"
        ),
        product(1368, "beztyutyunova-sumish-swipe-green-apple-250-g"),
        product(
          2298,
          "beztyutyunova-sumish-swipe-apple-punch-yabluchnij-punsh-50-gr"
        ),
        product(671, "beznikotinova-sumish-swipe-apple-punch-epl-panch-100-gr"),
        product(1410, "beztyutyunova-sumish-swipe-apple-punch-250-g"),
        product(2285, "beztyutyunova-sumish-swipe-pear-grusha-50-gr"),
        product(721, "beznikotinova-sumish-swipe-pear-grusha-100-gr"),
        product(1363, "beztyutyunova-sumish-swipe-pear-250-g"),
        product(150, "beztyutyunova-sumish-swipe-peach-persik-50-gr"),
        product(705, "beznikotinova-sumish-swipe-peach-persik-100-gr"),
        product(1390, "beztyutyunova-sumish-swipe-peach-250-g")
      ],
      fill: byId(151, 703, 1392, 674, 1411)
    },
    poltava: {
      products: [
        product(144, "beztyutyunova-sumish-swipe-mango-mango-50-gr"),
        product(694, "beznikotinova-sumish-swipe-mango-mango-100-gr"),
        product(1384, "beztyutyunova-sumish-swipe-mango-250-g"),
        product(
          153,
          "beztyutyunova-sumish-swipe-pineapple-mango-ananas-mango-50-gr"
        ),
        product(
          718,
          "beznikotinova-sumish-swipe-pineapple-mango-ananas-mango-100-gr"
        ),
        product(1358, "beztyutyunova-sumish-swipe-pineapple-mango-250-g"),
        product(
          161,
          "beztyutyunova-sumish-swipe-mango-orange-mint-mango-apelsin-m-yata-50-gr"
        ),
        product(
          693,
          "beznikotinova-sumish-swipe-mango-orange-mint-mango-apelsin-m-yata-100-gr"
        ),
        product(1382, "beztyutyunova-sumish-swipe-mango-orange-mint-250-g"),
        product(152, "beztyutyunova-sumish-swipe-pineapple-ananas-50-gr"),
        product(708, "beznikotinova-sumish-swipe-pineapple-ananas-100-gr"),
        product(1355, "beztyutyunova-sumish-swipe-pineapple-250-g")
      ],
      fill: byId(149, 704, 1385, 2293, 702, 1383)
    },
    cherkasy: {
      products: [
        product(
          2295,
          "beztyutyunova-sumish-swipe-strawberry-milkshake-polunichnij-milkshejk-50-gr"
        ),
        product(
          715,
          "beznikotinova-sumish-swipe-strawberry-milkshake-poluniczya-milkshejk-100-gr"
        ),
        product(1394, "beztyutyunova-sumish-swipe-strawberry-milkshake-250-g"),
        product(
          2290,
          "beztyutyunova-sumish-swipe-coconut-shake-kokosovij-shejk-50-gr"
        ),
        product(
          680,
          "beznikotinova-sumish-swipe-coconut-shake-kokos-shejk-100-gr"
        ),
        product(1374, "beztyutyunova-sumish-swipe-coconut-shake-250-g"),
        product(138, "beztyutyunova-sumish-swipe-strawberry-poluniczya-50-gr"),
        product(711, "beznikotinova-sumish-swipe-strawberry-poluniczya-100-gr"),
        product(1393, "beztyutyunova-sumish-swipe-strawberry-250-g"),
        product(
          335,
          "beztyutyunova-sumish-swipe-pina-colada-pina-kolada-50-gr"
        ),
        product(
          707,
          "beznikotinova-sumish-swipe-pina-colada-pina-kolada-100-gr"
        ),
        product(1373, "beztyutyunova-sumish-swipe-pina-colada-250-g")
      ],
      fill: byId(2287, 716, 1369, 2300, 678, 1416)
    },
    rivne: {
      products: [
        product(146, "beztyutyunova-sumish-swipe-melon-dinya-50-gr"),
        product(697, "beznikotinova-sumish-swipe-melon-dinya-100-gr"),
        product(1366, "beztyutyunova-sumish-swipe-melon-250-g"),
        product(
          148,
          "beztyutyunova-sumish-swipe-melon-watermelon-dinya-kavun-50-gr"
        ),
        product(
          699,
          "beznikotinova-sumish-swipe-melon-watermelon-dinya-kavun-100-gr"
        ),
        product(1371, "beztyutyunova-sumish-swipe-melon-watermelon-250-g"),
        product(
          147,
          "beztyutyunova-sumish-swipe-melon-blueberry-dinya-chorniczya-50-gr"
        ),
        product(
          696,
          "beznikotinova-sumish-swipe-melon-blueberry-dinya-chorniczya-100-gr"
        ),
        product(1409, "beztyutyunova-sumish-swipe-melon-blueberry-250-g"),
        product(
          154,
          "beztyutyunova-sumish-swipe-watermelon-currant-kavun-smorodina-50-gr"
        ),
        product(
          713,
          "beznikotinova-sumish-swipe-watermelon-currant-kavun-smorodina-100-gr"
        ),
        product(1372, "beztyutyunova-sumish-swipe-watermelon-currant-250-g")
      ],
      fill: byId(140, 668, 1406, 141, 682, 1398)
    },
    "ivano-frankivsk": {
      products: [
        product(681, "beznikotinova-sumish-swipe-cinnamon-koriczya-100-gr"),
        product(1379, "beztyutyunova-sumish-swipe-lemon-250-g"),
        product(
          164,
          "beztyutyunova-sumish-swipe-grape-juice-vinogradnij-sik-50-gr"
        ),
        product(
          709,
          "beznikotinova-sumish-swipe-pinky-twist-pinki-tvist-100-gr"
        ),
        product(
          678,
          "beznikotinova-sumish-swipe-berry-sorbet-yagoda-sorbet-100-gr"
        ),
        product(
          163,
          "beztyutyunova-sumish-swipe-pink-lemonade-rozhevij-limonad-50-gr"
        ),
        product(162, "beztyutyunova-sumish-swipe-mint-m-yata-50-gr"),
        product(1370, "beztyutyunova-sumish-swipe-kiwi-bloom-250-g"),
        product(129, "beztyutyunova-sumish-swipe-easy-needles-hvoya-50-gr"),
        product(1371, "beztyutyunova-sumish-swipe-melon-watermelon-250-g")
      ],
      fill: byId(2300, 2291)
    },
    ternopil: {
      products: [
        product(1356, "beztyutyunova-sumish-swipe-banana-jelly-250-g"),
        product(688, "beznikotinova-sumish-swipe-lemon-limon-100-gr"),
        product(143, "beztyutyunova-sumish-swipe-lemongrass-lemongras-50-gr"),
        product(
          709,
          "beznikotinova-sumish-swipe-pinky-twist-pinki-tvist-100-gr"
        ),
        product(669, "beznikotinova-sumish-swipe-cola-kola-100-gr"),
        product(703, "beznikotinova-sumish-swipe-peach-tea-persik-chaj-100-gr"),
        product(
          696,
          "beznikotinova-sumish-swipe-melon-blueberry-dinya-chorniczya-100-gr"
        ),
        product(690, "beznikotinova-sumish-swipe-lemongrass-lemongras-100-gr"),
        product(
          704,
          "beznikotinova-sumish-swipe-passion-orange-marakuya-apelsin-100-gr"
        ),
        product(
          685,
          "beznikotinova-sumish-swipe-grenade-crush-grenejd-krash-100-gr"
        )
      ],
      fill: byId(1409, 1402)
    },
    lutsk: {
      products: [
        product(1365, "beztyutyunova-sumish-swipe-swipe-energy-250-g"),
        product(
          153,
          "beztyutyunova-sumish-swipe-pineapple-mango-ananas-mango-50-gr"
        ),
        product(
          160,
          "beztyutyunova-sumish-swipe-triple-berry-fizz-yagidna-shipuchka-50-gr"
        ),
        product(132, "beztyutyunova-sumish-swipe-kiwi-bloom-kivi-50-gr"),
        product(
          136,
          "beztyutyunova-sumish-swipe-pinky-twist-grejpfrut-malina-poluniczya-50-gr"
        ),
        product(1415, "beztyutyunova-sumish-swipe-triple-berry-fizz-250-g"),
        product(1404, "beztyutyunova-sumish-swipe-easy-needles-250-g"),
        product(155, "beztyutyutnova-sumish-swipe-cola-kola-50-gr"),
        product(
          127,
          "beztyutyunova-sumish-swipe-banana-jelly-bananove-zhele-50-gr"
        ),
        product(134, "beztyutyunova-sumish-swipe-mors-mors-50-gr")
      ],
      fill: byId(2286, 1402)
    },
    uzhhorod: {
      products: [
        product(1355, "beztyutyunova-sumish-swipe-pineapple-250-g"),
        product(145, "beztyutyunova-sumish-swipe-margarita-margarita-50-gr"),
        product(1363, "beztyutyunova-sumish-swipe-pear-250-g"),
        product(
          698,
          "beznikotinova-sumish-swipe-morning-flakes-morning-flejks-100-gr"
        ),
        product(
          151,
          "beztyutyunova-sumish-swipe-peach-tea-persikovij-chaj-50-gr"
        ),
        product(142, "beztyutyunova-sumish-swipe-lemon-limon-50-gr"),
        product(695, "beznikotinova-sumish-swipe-margarita-margarita-100-gr"),
        product(692, "beznikotinova-sumish-swipe-lollipops-lollipops-100-gr"),
        product(
          704,
          "beznikotinova-sumish-swipe-passion-orange-marakuya-apelsin-100-gr"
        ),
        product(1371, "beztyutyunova-sumish-swipe-melon-watermelon-250-g")
      ],
      fill: byId(2285, 1401)
    },
    chernivtsi: {
      products: [
        product(1377, "beztyutyunova-sumish-swipe-lime-crush-250-g"),
        product(128, "beztyutyunova-sumish-swipe-cherry-splash-vishnya-50-gr"),
        product(1367, "beztyutyunova-sumish-swipe-bubble-gum-250-g"),
        product(
          710,
          "beznikotinova-sumish-swipe-swipe-energy-svajp-enerdzhi-100-gr"
        ),
        product(
          722,
          "beznikotinova-sumish-swipe-pumpkin-pie-garbuz-pirig-100-gr"
        ),
        product(1364, "beztyutyunova-sumish-swipe-pumpkin-pie-250-g"),
        product(1402, "beztyutyunova-sumish-swipe-pinky-twist-250-g"),
        product(700, "beznikotinova-sumish-swipe-mors-mors-100-gr"),
        product(1416, "beztyutyunova-sumish-swipe-berry-sorbet-250-g"),
        product(689, "beznikotinova-sumish-swipe-kiwi-bloom-kivi-blum-100-gr")
      ],
      fill: byId(2300, 2286)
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
    },
    "ivano-frankivsk": {
      products: [
        product(2377, "pod-sistema-vaporesso-eco-nano-pro-sakura-pink"),
        product(2369, "pod-sistema-vaporesso-eco-nano-2-misty-green"),
        product(2355, "pod-sistema-elf-bar-elfx-bilij"),
        product(2361, "pod-sistema-lost-vape-galaxy-s360-mystic"),
        product(2368, "pod-sistema-vaporesso-eco-nano-2-mistic-purple"),
        product(2374, "pod-sistema-vaporesso-eco-nano-pro-emerald-green"),
        product(2356, "pod-sistema-elf-bar-elfx-rozhevij"),
        product(2362, "pod-sistema-lost-vape-galaxy-t360-lava"),
        product(2364, "pod-sistema-vaporesso-eco-nano-2-night-dark"),
        product(2360, "pod-sistema-lost-vape-galaxy-s360-ignite")
      ],
      fill: byId(2378, 2376)
    },
    ternopil: {
      products: [
        product(2372, "pod-sistema-vaporesso-eco-nano-pro-coffee-brown"),
        product(2361, "pod-sistema-lost-vape-galaxy-s360-mystic"),
        product(2378, "pod-sistema-vaporesso-eco-nano-pro-silver"),
        product(2365, "pod-sistema-vaporesso-eco-nano-2-sunkissed-amber"),
        product(2368, "pod-sistema-vaporesso-eco-nano-2-mistic-purple"),
        product(2357, "pod-sistema-elf-bar-elfx-sinij"),
        product(2366, "pod-sistema-vaporesso-eco-nano-2-sky-blue"),
        product(2359, "pod-sistema-elf-bar-elfx-chornij"),
        product(2374, "pod-sistema-vaporesso-eco-nano-pro-emerald-green"),
        product(2363, "pod-sistema-lost-vape-galaxy-t360-ocean")
      ],
      fill: byId(2377, 2376)
    },
    lutsk: {
      products: [
        product(2363, "pod-sistema-lost-vape-galaxy-t360-ocean"),
        product(2367, "pod-sistema-vaporesso-eco-nano-2-pristine-white"),
        product(2359, "pod-sistema-elf-bar-elfx-chornij"),
        product(2360, "pod-sistema-lost-vape-galaxy-s360-ignite"),
        product(2370, "pod-sistema-vaporesso-eco-nano-2-cali-blue"),
        product(2373, "pod-sistema-vaporesso-eco-nano-pro-coral-red"),
        product(2362, "pod-sistema-lost-vape-galaxy-t360-lava"),
        product(2374, "pod-sistema-vaporesso-eco-nano-pro-emerald-green"),
        product(2375, "pod-sistema-vaporesso-eco-nano-pro-gunmetal"),
        product(2355, "pod-sistema-elf-bar-elfx-bilij")
      ],
      fill: byId(2378, 2377)
    },
    uzhhorod: {
      products: [
        product(2377, "pod-sistema-vaporesso-eco-nano-pro-sakura-pink"),
        product(2376, "pod-sistema-vaporesso-eco-nano-pro-ocean-blue"),
        product(2362, "pod-sistema-lost-vape-galaxy-t360-lava"),
        product(2366, "pod-sistema-vaporesso-eco-nano-2-sky-blue"),
        product(2375, "pod-sistema-vaporesso-eco-nano-pro-gunmetal"),
        product(2370, "pod-sistema-vaporesso-eco-nano-2-cali-blue"),
        product(2371, "pod-sistema-vaporesso-eco-nano-2-blossom-pink"),
        product(2360, "pod-sistema-lost-vape-galaxy-s360-ignite"),
        product(2356, "pod-sistema-elf-bar-elfx-rozhevij"),
        product(2357, "pod-sistema-elf-bar-elfx-sinij")
      ],
      fill: byId(2378, 2374)
    },
    chernivtsi: {
      products: [
        product(2367, "pod-sistema-vaporesso-eco-nano-2-pristine-white"),
        product(2361, "pod-sistema-lost-vape-galaxy-s360-mystic"),
        product(2359, "pod-sistema-elf-bar-elfx-chornij"),
        product(2370, "pod-sistema-vaporesso-eco-nano-2-cali-blue"),
        product(2372, "pod-sistema-vaporesso-eco-nano-pro-coffee-brown"),
        product(2356, "pod-sistema-elf-bar-elfx-rozhevij"),
        product(2378, "pod-sistema-vaporesso-eco-nano-pro-silver"),
        product(2376, "pod-sistema-vaporesso-eco-nano-pro-ocean-blue"),
        product(2369, "pod-sistema-vaporesso-eco-nano-2-misty-green"),
        product(2373, "pod-sistema-vaporesso-eco-nano-pro-coral-red")
      ],
      fill: byId(2377, 2375)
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
    },
    "ivano-frankivsk": {
      products: [
        product(
          2029,
          "bong-sklyanij-amsterdam-limited-edition-mixed-bubbler-16-sm-50-mm-shlif-14-5-mm"
        ),
        product(2011, "bong-sklyanij-mistiq-40-sm-45-mm-shlif-18-8-mm"),
        product(2010, "bong-sklyanij-mistiq-25-sm-24-mm-shlif-14-5-mm"),
        product(
          2044,
          "bong-sklyanij-boost-pro-beaker-44-sm-50-mm-shlif-18-8-mm"
        ),
        product(2016, "bong-sklyanij-mistiq-30-sm-40-mm-shlif-18-8-mm"),
        product(2009, "bong-sklyanij-mistiq-48-sm-26-mm-shlif-18-8-mm"),
        product(1866, "bong-sklyanij-glass-psycho-35-sm-40-mm-shlif-14-5-mm"),
        product(
          2021,
          "bong-sklyanij-rasta-hangover-multi-leaf-26-sm-32-mm-shlif-14-5-mm"
        ),
        product(2043, "bong-sklyanij-grace-glass-saxo-green-bubbler-18-sm"),
        product(2026, "bong-sklyanij-rasta-lion-35-sm-36-mm-shlif-14-5-mm")
      ],
      fill: byId(2351, 2350)
    },
    ternopil: {
      products: [
        product(
          2023,
          "bong-sklyanij-green-xxx-amsterdam-leaf-45-sm-50-mm-shlif-18-8-mm"
        ),
        product(1866, "bong-sklyanij-glass-psycho-35-sm-40-mm-shlif-14-5-mm"),
        product(2020, "bong-sklyanij-amsterdam-30-sm-40-mm-shlif-18-8-mm"),
        product(
          2035,
          "bong-sklyanij-black-leaf-multi-leaf-40-sm-40-mm-shlif-14-5-mm"
        ),
        product(2026, "bong-sklyanij-rasta-lion-35-sm-36-mm-shlif-14-5-mm"),
        product(2015, "bong-sklyanij-mistiq-35-sm-40-mm-shlif-18-8-mm"),
        product(2031, "bong-sklyanij-boost-cane-45-sm-45-mm-shlif-18-8-mm"),
        product(
          2053,
          "bong-sklyanij-grace-glass-black-triple-tree-arm-percolator-40-sm-50-mm-shlif-29-2-18-8-mm"
        ),
        product(
          2042,
          "bong-sklyanij-grace-glass-limited-edition-black-barrel-bong-42-sm-55-mm-shlif-18-8-mm"
        ),
        product(
          2027,
          "bong-sklyanij-amsterdam-limited-edition-oil-bong-24-sm-shlif-14-5-mm"
        )
      ],
      fill: byId(2013, 2012)
    },
    lutsk: {
      products: [
        product(
          2027,
          "bong-sklyanij-amsterdam-limited-edition-oil-bong-24-sm-shlif-14-5-mm"
        ),
        product(2039, "bong-sklyanij-boost-bouncer-41-sm-50-mm-shlif-18-8-mm"),
        product(
          2035,
          "bong-sklyanij-black-leaf-multi-leaf-40-sm-40-mm-shlif-14-5-mm"
        ),
        product(2024, "bong-sklyanij-tribal-tattoo-60-sm-50-mm-shlif-18-8-mm"),
        product(1865, "bong-akrilovij-amsterdam-grip-bong-32-sm-shlif-10-mm"),
        product(2033, "bong-sklyanij-boost-cane-ice-49-sm-50-mm-shlif-18-8-mm"),
        product(2011, "bong-sklyanij-mistiq-40-sm-45-mm-shlif-18-8-mm"),
        product(2022, "bong-sklyanij-mistiq-35-sm-100-mm-shlif-18-8-mm"),
        product(2048, "bong-sklyanij-boost-beaker-44-sm-50-mm-shlif-18-8-mm"),
        product(
          2021,
          "bong-sklyanij-rasta-hangover-multi-leaf-26-sm-32-mm-shlif-14-5-mm"
        )
      ],
      fill: byId(2029, 2046)
    },
    uzhhorod: {
      products: [
        product(2020, "bong-sklyanij-amsterdam-30-sm-40-mm-shlif-18-8-mm"),
        product(
          2351,
          "bong-sklyanij-grace-glass-spaceship-alien-bong-blue-18-sm-70-25-mm-shlif-18-8-mm"
        ),
        product(1866, "bong-sklyanij-glass-psycho-35-sm-40-mm-shlif-14-5-mm"),
        product(2019, "bong-sklyanij-mistiq-14-sm-25-mm"),
        product(2033, "bong-sklyanij-boost-cane-ice-49-sm-50-mm-shlif-18-8-mm"),
        product(2016, "bong-sklyanij-mistiq-30-sm-40-mm-shlif-18-8-mm"),
        product(2025, "bong-sklyanij-mistiq-21-sm-38-mm-shlif-14-5-mm"),
        product(
          2023,
          "bong-sklyanij-green-xxx-amsterdam-leaf-45-sm-50-mm-shlif-18-8-mm"
        ),
        product(2028, "bong-sklyanij-rasta-hangover-33-sm-35-mm-shlif-14-5-mm"),
        product(2012, "bong-sklyanij-mistiq-35-sm-35-mm-shlif-18-8-mm")
      ],
      fill: byId(2350, 2018)
    },
    chernivtsi: {
      products: [
        product(2030, "bong-sklyanij-mistiq-14-sm-22-mm"),
        product(2013, "bong-sklyanij-mistiq-35-sm-20-mm-shlif-14-5-mm"),
        product(2017, "bong-sklyanij-mistiq-25-sm-39-mm-shlif-18-8-mm"),
        product(2031, "bong-sklyanij-boost-cane-45-sm-45-mm-shlif-18-8-mm"),
        product(
          2037,
          "bong-sklyanij-rasta-hangover-multi-leaf-35-sm-40-mm-shlif-14-5-mm"
        ),
        product(2011, "bong-sklyanij-mistiq-40-sm-45-mm-shlif-18-8-mm"),
        product(
          2029,
          "bong-sklyanij-amsterdam-limited-edition-mixed-bubbler-16-sm-50-mm-shlif-14-5-mm"
        ),
        product(
          2049,
          "bong-sklyanij-leaf-green-line-39-sm-40-mm-shlif-14-5-mm"
        ),
        product(
          2023,
          "bong-sklyanij-green-xxx-amsterdam-leaf-45-sm-50-mm-shlif-18-8-mm"
        ),
        product(2024, "bong-sklyanij-tribal-tattoo-60-sm-50-mm-shlif-18-8-mm")
      ],
      fill: byId(2055, 2012)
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
    },
    "ivano-frankivsk": {
      products: [
        product(1562, "vugillya-kokosove-panda-cube-xl-25-mm-1-kg-72-sht"),
        product(
          1560,
          "vugillya-kokosove-cocobration-premium-26-mm-1-kg-64-sht"
        ),
        product(1559, "vugillya-kokosove-cocobration-27-mm-6-sht"),
        product(1555, "vugillya-kokosove-avalon-25-mm-1-kg-72-sht-u-korobczi"),
        product(1554, "vugillya-gorihove-mind-horeca-25-mm-1-kg-72-sht"),
        product(1561, "vugillya-kokosove-cocotime-25-mm-1-kg-72-sht"),
        product(264, "vugillya-kokosove-dlya-kalyanu-coco-yahya-asseel-0-5-kg"),
        product(274, "gorihove-vugillya-gresco-1-kg-v-korobczi")
      ],
      fill: byId(1558, 1557)
    },
    ternopil: {
      products: [
        product(
          1560,
          "vugillya-kokosove-cocobration-premium-26-mm-1-kg-64-sht"
        ),
        product(1558, "vugillya-kokosove-cocobration-26-mm-6-sht"),
        product(
          1557,
          "vugillya-kokosove-avalon-mercy-dlya-kalauda-segmenti-1-kg-72-sht"
        ),
        product(1561, "vugillya-kokosove-cocotime-25-mm-1-kg-72-sht"),
        product(
          255,
          "vugillya-kokosove-dlya-kalyanu-coco-yahya-elegance-king-calaud-1kg"
        ),
        product(260, "vugillya-dlya-kalyanu-coco-yahya-elegance-1kg"),
        product(264, "vugillya-kokosove-dlya-kalyanu-coco-yahya-asseel-0-5-kg"),
        product(
          257,
          "vugillya-kokosove-dlya-kalyanu-coco-yahya-asseel-bez-up-1kg"
        )
      ],
      fill: byId(1559, 1555)
    },
    lutsk: {
      products: [
        product(1562, "vugillya-kokosove-panda-cube-xl-25-mm-1-kg-72-sht"),
        product(
          1560,
          "vugillya-kokosove-cocobration-premium-26-mm-1-kg-64-sht"
        ),
        product(1559, "vugillya-kokosove-cocobration-27-mm-6-sht"),
        product(
          1557,
          "vugillya-kokosove-avalon-mercy-dlya-kalauda-segmenti-1-kg-72-sht"
        ),
        product(1561, "vugillya-kokosove-cocotime-25-mm-1-kg-72-sht"),
        product(
          255,
          "vugillya-kokosove-dlya-kalyanu-coco-yahya-elegance-king-calaud-1kg"
        ),
        product(265, "vugillya-kokosove-dlya-kalyana-gorilla-2-5h2-5-1kg"),
        product(274, "gorihove-vugillya-gresco-1-kg-v-korobczi")
      ],
      fill: byId(1555, 1558)
    },
    uzhhorod: {
      products: [
        product(1562, "vugillya-kokosove-panda-cube-xl-25-mm-1-kg-72-sht"),
        product(1558, "vugillya-kokosove-cocobration-26-mm-6-sht"),
        product(1555, "vugillya-kokosove-avalon-25-mm-1-kg-72-sht-u-korobczi"),
        product(1554, "vugillya-gorihove-mind-horeca-25-mm-1-kg-72-sht"),
        product(1561, "vugillya-kokosove-cocotime-25-mm-1-kg-72-sht"),
        product(260, "vugillya-dlya-kalyanu-coco-yahya-elegance-1kg"),
        product(264, "vugillya-kokosove-dlya-kalyanu-coco-yahya-asseel-0-5-kg"),
        product(
          257,
          "vugillya-kokosove-dlya-kalyanu-coco-yahya-asseel-bez-up-1kg"
        )
      ],
      fill: byId(1560, 1559)
    },
    chernivtsi: {
      products: [
        product(
          1560,
          "vugillya-kokosove-cocobration-premium-26-mm-1-kg-64-sht"
        ),
        product(1558, "vugillya-kokosove-cocobration-26-mm-6-sht"),
        product(
          1557,
          "vugillya-kokosove-avalon-mercy-dlya-kalauda-segmenti-1-kg-72-sht"
        ),
        product(1554, "vugillya-gorihove-mind-horeca-25-mm-1-kg-72-sht"),
        product(264, "vugillya-kokosove-dlya-kalyanu-coco-yahya-asseel-0-5-kg"),
        product(
          257,
          "vugillya-kokosove-dlya-kalyanu-coco-yahya-asseel-bez-up-1kg"
        ),
        product(265, "vugillya-kokosove-dlya-kalyana-gorilla-2-5h2-5-1kg"),
        product(274, "gorihove-vugillya-gresco-1-kg-v-korobczi")
      ],
      fill: byId(1559, 1555)
    }
  }
};

export const HOOKAH_HOME_SELECTION: LandingSelection = {
  products: [
    product(227, "kalyan-yahya-snake"),
    product(918, "kalyan-hornet-eco-01"),
    product(1443, "hookah-magnum-blue-4583349155"),
    product(234, "kalyan-yahya-stick"),
    product(935, "kalyan-hornet-trophy-chornij"),
    product(1354, "storm-hookah-rocket-clear-4583349389"),
    product(2230, "kalyan-yahya-stick-full-version"),
    product(934, "kalyan-hornet-tower-mini"),
    product(191, "kal-ya-n-gramm-solo-chornij"),
    product(204, "kal-ya-n-yahya-kernel-mini-chornij"),
    product(932, "kalyan-hornet-nozzle-black"),
    product(1433, "hookah-futr-black-4583349459"),
    product(248, "kalyan-yahya-minimal-sinij"),
    product(922, "kalyan-hornet-flash-fioletovij"),
    product(1422, "hookah-black-flash-bang-blue-4583349465"),
    product(220, "kalyan-yahya-s200-chornij"),
    product(929, "kalyan-hornet-max-chornij"),
    product(1447, "hookah-revolt-flame-blue-4583349496"),
    product(2232, "kalyan-yahya-elegance-560-chornij"),
    product(926, "kalyan-hornet-m490-bilij"),
    product(1425, "hookah-bmw-x5-black-4583349476"),
    product(1437, "hookah-honeycomb-blue-4583349524"),
    product(1453, "hookah-sphere-black-blue-4583349473"),
    product(1449, "hookah-sleek-black-4583349487")
  ],
  fill: byId(921, 925, 919, 936, 930, 927, 923, 190, 244, 245, 213)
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
