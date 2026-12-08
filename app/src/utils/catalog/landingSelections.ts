import type { CitySlug } from "./catalogLandings";
import type { ListFilters } from "./filters";
import { type SortOption, sortFields } from "./sort";

export const SELECTION_SIZE = 24;
// Below this many cards a selection is reported as thin; it never borrows the section's own listing.
export const MIN_SELECTION_SIZE = 8;
// Fill-up products need this many units, so a model about to sell out is never added by a rule.
export const FILL_MIN_UNITS = 2;

export interface SelectionCondition {
  field: string;
  operator:
    | "eq"
    | "ne"
    | "in"
    | "notIn"
    | "lt"
    | "lte"
    | "gt"
    | "gte"
    | "containsi"
    | "notContainsi"
    | "startsWith";
  value: string | number | boolean | readonly (string | number)[];
}

export interface LandingSelection {
  // Product odIds in display order; the name only labels the entry.
  products: readonly { id: number; name: string }[];
  // Conditions, all together, for products that take the place of sold-out listed ones.
  fill?: readonly SelectionCondition[];
  fillSort?: SortOption;
}

export type SelectionSectionKey = "hookah" | "swipe";

const product = (id: number, name: string) => ({ id, name });

export const LANDING_SELECTIONS: Record<
  SelectionSectionKey,
  Partial<Record<CitySlug, LandingSelection>>
> = {
  hookah: {
    kyiv: {
      products: [
        product(619, "KARMA 3.0 Black"),
        product(900, "Totem Monolit Ultra Premium Set"),
        product(894, "Totem Monolit Ultra"),
        product(628, "Karma 0.1 Epoxy White"),
        product(826, "Totem Idol Full Black"),
        product(625, "KARMA 3.0 Walnut"),
        product(896, "Totem Monolit Ultra Wood Cherry"),
        product(821, "Tiaga Astra Crystal Золотий"),
        product(649, "Karma 3.0 Brown"),
        product(652, "Karma 3.0 Mini Black"),
        product(621, "KARMA 3.0 Clear Walnut"),
        product(624, "KARMA 3.0 Mini Line Red"),
        product(636, "Karma 0.0 Black"),
        product(656, "Karma 3.1 Black"),
        product(646, "Karma 1.2 Brown"),
        product(641, "Karma 0.1 Black"),
        product(664, "Karma 3.3 Yellow"),
        product(643, "Karma 1.1 Brown"),
        product(587, "GRAMM Solo Black"),
        product(929, "Hornet MAX Чорний"),
        product(940, "Hornet Tube Чорний")
      ],
      fill: [{ field: "price", operator: "gte", value: 5000 }],
      fillSort: "expensive"
    },
    kharkiv: {
      products: [
        product(826, "Totem Idol Full Black"),
        product(597, "Yahya Elegance SS 01 Black"),
        product(816, "Tiaga Astra Аметист"),
        product(808, "Tiaga Iris Чорний"),
        product(194, "GRAMM SOLO Purple (Сріблястий)"),
        product(788, "Aroma Zulu Чорний"),
        product(780, "Aroma X-Ray Білий"),
        product(913, "Hornet Capsule Білий"),
        product(932, "Hornet Nozzle Black"),
        product(926, "Hornet M490 Білий"),
        product(894, "Totem Monolit Ultra"),
        product(897, "Totem Monolit Ultra Wood Pure"),
        product(822, "Tiaga Astra Crystal Срібний"),
        product(220, "Yahya S200 (Чорний)"),
        product(918, "Hornet ECO 01"),
        product(610, "Sunrise Classic Wood Black"),
        product(723, "Aroma Classic Чорний"),
        product(805, "Tiaga Бита Чорний"),
        product(208, "YAHYA SPRAY (Чорний)"),
        product(654, "Karma 3.1 Green"),
        product(901, "Hornet A Білий"),
        product(938, "Hornet Tube Білий")
      ],
      fill: [
        {
          field: "brand.slug",
          operator: "in",
          value: ["tiaga", "totem", "yahya", "aroma", "gramm"]
        }
      ],
      fillSort: "popular"
    },
    dnipro: {
      products: [
        product(724, "Aroma Classic Білий"),
        product(590, "GRAMM Solo Green"),
        product(809, "Tiaga Iris Бордовий"),
        product(903, "Hornet A Синій"),
        product(825, "Totem Idol Burned Cherry"),
        product(611, "Sunrise Classic Wood Brown"),
        product(742, "Aroma X-Ray Mini Білий"),
        product(638, "Karma 0.1 Green"),
        product(907, "Hornet B Синій"),
        product(911, "Hornet C Синій"),
        product(616, "Sunrise Windskull new Green Rock"),
        product(895, "Totem Monolit Ultra Wood Black"),
        product(894, "Totem Monolit Ultra"),
        product(628, "Karma 0.1 Epoxy White"),
        product(624, "KARMA 3.0 Mini Line Red"),
        product(755, "Aroma Golf Білий"),
        product(753, "Aroma Delta Чорний"),
        product(806, "Tiaga Бита Рожевий"),
        product(817, "Tiaga Astra Срібний"),
        product(727, "Aroma Mike Бірюзовий"),
        product(283, "Gramm ECO mini Світле дерево"),
        product(787, "Aroma Zulu Коричневий")
      ],
      fill: [{ field: "name", operator: "startsWith", value: "Шахта" }],
      fillSort: "popular"
    },
    lviv: {
      products: [
        product(739, "Aroma Mini Чорний"),
        product(291, "Gramm ERA Voyager"),
        product(813, "Tiaga Iris Бузковий"),
        product(617, "Sunrise Windskull Lite Black"),
        product(195, "GRAMM SOLO Purple (Чорний)"),
        product(622, "KARMA 3.0 Clear Brown"),
        product(299, "Gipsy Фіолетовий"),
        product(725, "Aroma Mike Сірий"),
        product(280, "Gramm ECO mini Чорно-Золотий"),
        product(589, "GRAMM Solo Blue"),
        product(820, "Tiaga Astra Crystal Фіолетовий"),
        product(818, "Tiaga Astra Золотий"),
        product(612, "Sunrise Classic Wood Tesla"),
        product(900, "Totem Monolit Ultra Premium Set"),
        product(826, "Totem Idol Full Black"),
        product(655, "Karma 3.1 Brown"),
        product(645, "Karma 1.2 White"),
        product(631, "Karma 0.0 Yellow"),
        product(781, "Aroma X-Ray Чорний"),
        product(766, "Aroma Lima Світло-коричневий"),
        product(770, "Aroma Oscar Синій"),
        product(807, "Tiaga Бита Червоний")
      ],
      fill: [{ field: "country", operator: "eq", value: "Ukraine" }],
      fillSort: "popular"
    },
    odesa: {
      products: [
        product(216, "Yahya Smoke"),
        product(190, "GRAMM SOLO (Сріблястий)"),
        product(225, "Yahya Skull (Червоний)"),
        product(918, "Hornet ECO 01"),
        product(619, "KARMA 3.0 Black"),
        product(900, "Totem Monolit Ultra Premium Set"),
        product(179, "YAHYA CAPSULE (Блакитний)"),
        product(213, "Yahya Nozzle (Чорний)"),
        product(208, "YAHYA SPRAY (Чорний)"),
        product(204, "YAHYA KERNEL MINI (Чорний)"),
        product(245, "Yahya Lotus Click Mini (Червоний)"),
        product(234, "Yahya Stick"),
        product(187, "YAHYA SKY (Сріблястий)"),
        product(597, "Yahya Elegance SS 01 Black"),
        product(914, "Hornet Capsule Червоний"),
        product(935, "Hornet Trophy Чорний"),
        product(933, "Hornet SS01"),
        product(939, "Hornet Tube Червоний"),
        product(928, "Hornet MAX Червоний")
      ],
      fill: [
        { field: "name", operator: "notContainsi", value: "шахта" },
        {
          field: "brand.slug",
          operator: "in",
          value: ["yahya", "gramm", "karma", "totem"]
        }
      ],
      fillSort: "popular"
    },
    zaporizhzhia: {
      products: [
        product(904, "Hornet A Жовтий"),
        product(614, "Sunrise Windskull new Rock"),
        product(915, "Hornet Capsule Чорний"),
        product(216, "Yahya Smoke"),
        product(819, "Tiaga Astra Crystal Синій"),
        product(754, "Aroma Delta Білий"),
        product(191, "GRAMM SOLO (Чорний)"),
        product(908, "Hornet B Жовтий"),
        product(912, "Hornet C Жовтий"),
        product(936, "Hornet Trophy Срібний"),
        product(930, "Hornet MAX Фіолетовий"),
        product(667, "Karma 3.3 Brown"),
        product(178, "YAHYA CAPSULE (Фіолетовий)"),
        product(900, "Totem Monolit Ultra Premium Set"),
        product(617, "Sunrise Windskull Lite Black"),
        product(783, "Aroma Yankee Білий"),
        product(281, "Gramm ECO mini Чорно-Червоний"),
        product(810, "Tiaga Iris Сірий"),
        product(613, "Sunrise Classic Wood White"),
        product(222, "Yahya Skull (Синій)")
      ],
      fill: [
        {
          field: "brand.slug",
          operator: "in",
          value: ["sunrise", "tiaga", "yahya", "gramm", "totem"]
        }
      ],
      fillSort: "popular"
    },
    vinnytsia: {
      products: [
        product(915, "Hornet Capsule Чорний"),
        product(222, "Yahya Skull (Синій)"),
        product(739, "Aroma Mini Чорний"),
        product(245, "Yahya Lotus Click Mini (Червоний)"),
        product(172, "YAHYA CAPSULE (Червоний)"),
        product(751, "Aroma Charlie Mini Білий"),
        product(918, "Hornet ECO 01"),
        product(288, "Gramm ERA Alien"),
        product(784, "Aroma Yankee Mini Чорний"),
        product(741, "Aroma X-Ray Mini Чорний"),
        product(917, "Hornet Capsule Синій"),
        product(225, "Yahya Skull (Червоний)"),
        product(740, "Aroma Mini Білий"),
        product(244, "Yahya Lotus Click Mini (Синій)"),
        product(179, "YAHYA CAPSULE (Блакитний)"),
        product(752, "Aroma Charlie Mini Чорний"),
        product(785, "Aroma Yankee Mini Білий"),
        product(742, "Aroma X-Ray Mini Білий"),
        product(290, "Gramm ERA Dead Space"),
        product(938, "Hornet Tube Білий"),
        product(934, "Hornet Tower mini")
      ],
      fill: [
        { field: "currentProduct.hookah.height", operator: "eq", value: "to30" }
      ],
      fillSort: "popular"
    },
    zhytomyr: {
      products: [
        product(904, "Hornet A Жовтий"),
        product(820, "Tiaga Astra Crystal Фіолетовий"),
        product(906, "Hornet B Червоний"),
        product(616, "Sunrise Windskull new Green Rock"),
        product(813, "Tiaga Iris Бузковий"),
        product(911, "Hornet C Синій"),
        product(289, "Gramm ERA Andromeda"),
        product(631, "Karma 0.0 Yellow"),
        product(809, "Tiaga Iris Бордовий"),
        product(821, "Tiaga Astra Crystal Золотий"),
        product(903, "Hornet A Синій"),
        product(617, "Sunrise Windskull Lite Black"),
        product(590, "GRAMM Solo Green"),
        product(633, "Karma 0.0 Green"),
        product(905, "Hornet B Білий"),
        product(814, "Tiaga Iris Зелений"),
        product(291, "Gramm ERA Voyager"),
        product(912, "Hornet C Жовтий"),
        product(916, "Hornet Capsule Фіолетовий"),
        product(819, "Tiaga Astra Crystal Синій"),
        product(589, "GRAMM Solo Blue"),
        product(812, "Tiaga Iris Рожевий"),
        product(914, "Hornet Capsule Червоний"),
        product(924, "Hornet Flash Жовтий")
      ],
      fill: [
        { field: "name", operator: "startsWith", value: "Шахта" },
        {
          field: "brand.slug",
          operator: "in",
          value: ["tiaga", "sunrise", "gramm", "karma"]
        }
      ],
      fillSort: "new"
    },
    khmelnytskyi: {
      products: [
        product(900, "Totem Monolit Ultra Premium Set"),
        product(625, "KARMA 3.0 Walnut"),
        product(225, "Yahya Skull (Червоний)"),
        product(726, "Aroma Mike Золотий"),
        product(816, "Tiaga Astra Аметист"),
        product(646, "Karma 1.2 Brown"),
        product(651, "Karma 3.0 Mini Walnut"),
        product(724, "Aroma Classic Білий"),
        product(293, "Gramm ERA Big Bang"),
        product(894, "Totem Monolit Ultra"),
        product(808, "Tiaga Iris Чорний"),
        product(220, "Yahya S200 (Чорний)"),
        product(822, "Tiaga Astra Crystal Срібний"),
        product(645, "Karma 1.2 White"),
        product(177, "YAHYA CAPSULE (Білий)"),
        product(727, "Aroma Mike Бірюзовий"),
        product(818, "Tiaga Astra Золотий"),
        product(191, "GRAMM SOLO (Чорний)"),
        product(754, "Aroma Delta Білий"),
        product(756, "Aroma Golf Чорний"),
        product(937, "Hornet Trophy Золотий")
      ],
      fill: [
        { field: "price", operator: "gte", value: 2300 },
        {
          field: "brand.slug",
          operator: "in",
          value: ["aroma", "karma", "tiaga", "totem", "gramm"]
        }
      ],
      fillSort: "popular"
    },
    poltava: {
      products: [
        product(204, "YAHYA KERNEL MINI (Чорний)"),
        product(187, "YAHYA SKY (Сріблястий)"),
        product(918, "Hornet ECO 01"),
        product(234, "Yahya Stick"),
        product(194, "GRAMM SOLO Purple (Сріблястий)"),
        product(216, "Yahya Smoke"),
        product(220, "Yahya S200 (Чорний)"),
        product(227, "Yahya Snake"),
        product(925, "Hornet Futr"),
        product(931, "Hornet MAX Зелений"),
        product(936, "Hornet Trophy Срібний"),
        product(195, "GRAMM SOLO Purple (Чорний)"),
        product(248, "YAHYA Minimal (Синій)"),
        product(900, "Totem Monolit Ultra Premium Set"),
        product(222, "Yahya Skull (Синій)"),
        product(244, "Yahya Lotus Click Mini (Синій)")
      ],
      fill: [
        { field: "name", operator: "notContainsi", value: "шахта" },
        { field: "price", operator: "lte", value: 3000 },
        { field: "brand.slug", operator: "in", value: ["yahya", "gramm"] }
      ],
      fillSort: "popular"
    },
    cherkasy: {
      products: [
        product(636, "Karma 0.0 Black"),
        product(619, "KARMA 3.0 Black"),
        product(208, "YAHYA SPRAY (Чорний)"),
        product(643, "Karma 1.1 Brown"),
        product(787, "Aroma Zulu Коричневий"),
        product(655, "Karma 3.1 Brown"),
        product(900, "Totem Monolit Ultra Premium Set"),
        product(649, "Karma 3.0 Brown"),
        product(942, "Hornet Wing"),
        product(933, "Hornet SS01"),
        product(597, "Yahya Elegance SS 01 Black"),
        product(738, "Aroma Zulu 2.0 Чорний"),
        product(642, "Karma 1.1 White"),
        product(662, "Karma 3.2 Yellow"),
        product(667, "Karma 3.3 Brown"),
        product(621, "KARMA 3.0 Clear Walnut"),
        product(647, "Karma 1.2 Black"),
        product(790, "Aroma Zulu Чорно-червоний"),
        product(657, "Karma 3.1 Yellow"),
        product(665, "Karma 3.3 Red")
      ],
      fill: [
        {
          field: "currentProduct.hookah.height",
          operator: "eq",
          value: "from55"
        },
        {
          field: "brand.slug",
          operator: "in",
          value: ["karma", "aroma", "yahya", "totem"]
        }
      ],
      fillSort: "popular"
    },
    rivne: {
      products: [
        product(778, "Aroma Tango Світло-коричневий"),
        product(805, "Tiaga Бита Чорний"),
        product(611, "Sunrise Classic Wood Brown"),
        product(897, "Totem Monolit Ultra Wood Pure"),
        product(640, "Karma 0.1 Brown"),
        product(283, "Gramm ECO mini Світле дерево"),
        product(762, "Aroma Lima Темно-коричневий"),
        product(825, "Totem Idol Burned Cherry"),
        product(746, "Aroma Bravo Синій"),
        product(772, "Aroma Oscar Світло-коричневий"),
        product(791, "Aroma Zulu Чорно-жовтий"),
        product(635, "Karma 0.0 Blue"),
        product(613, "Sunrise Classic Wood White"),
        product(806, "Tiaga Бита Рожевий"),
        product(896, "Totem Monolit Ultra Wood Cherry"),
        product(622, "KARMA 3.0 Clear Brown"),
        product(779, "Aroma Tango Білий"),
        product(826, "Totem Idol Full Black"),
        product(654, "Karma 3.1 Green"),
        product(767, "Aroma Lima Червоний"),
        product(280, "Gramm ECO mini Чорно-Золотий"),
        product(747, "Aroma Bravo Темно-коричневий"),
        product(770, "Aroma Oscar Синій"),
        product(628, "Karma 0.1 Epoxy White")
      ],
      fill: [
        {
          field: "currentProduct.hookah.material",
          operator: "containsi",
          value: "wood"
        }
      ],
      fillSort: "popular"
    }
  },
  swipe: {
    kyiv: {
      products: [
        product(1367, "Bubble Gum 250 g"),
        product(1401, "Lollipops 250 g"),
        product(1356, "Banana Jelly 250 g"),
        product(1395, "Morning Flakes 250 g"),
        product(156, "Bubble Gum 50 g"),
        product(158, "Lollipops 50 g"),
        product(127, "Banana Jelly 50 g"),
        product(133, "Morning Flakes 50 g"),
        product(679, "Bubble Gum 100 g"),
        product(692, "Lollipops 100 g"),
        product(676, "Banana Jelly 100 g"),
        product(698, "Morning Flakes 100 g")
      ]
    },
    kharkiv: {
      products: [
        product(138, "Strawberry 50 g"),
        product(711, "Strawberry 100 g"),
        product(1393, "Strawberry 250 g"),
        product(163, "Pink Lemonade 50 g"),
        product(706, "Pink Lemonade 100 g"),
        product(1397, "Pink Lemonade 250 g"),
        product(128, "Cherry Splash 50 g"),
        product(670, "Cherry Splash 100 g"),
        product(1359, "Cherry Splash 250 g"),
        product(131, "Grenade Crush 50 g"),
        product(685, "Grenade Crush 100 g"),
        product(1362, "Grenade Crush 250 g")
      ]
    },
    lviv: {
      products: [
        product(1399, "Tiramisu 250 g"),
        product(1369, "Zhushenka 250 g"),
        product(1374, "Coconut Shake 250 g"),
        product(1394, "Strawberry Milkshake 250 g"),
        product(1411, "Apple Tart 250 g"),
        product(159, "Tiramisu 50 g"),
        product(126, "Apple Tart 50 g"),
        product(716, "Zhushenka 100 g"),
        product(680, "Coconut Shake 100 g"),
        product(715, "Strawberry Milkshake 100 g"),
        product(714, "Tiramisu 100 g"),
        product(674, "Apple Tart 100 g")
      ]
    },
    odesa: {
      products: [
        product(1373, "Pina Colada 250 g"),
        product(1386, "Margarita 250 g"),
        product(1389, "Orangecello 250 g"),
        product(1392, "Peach Tea 250 g"),
        product(1376, "Cola 250 g"),
        product(1397, "Pink Lemonade 250 g"),
        product(1410, "Apple Punch 250 g"),
        product(671, "Apple Punch 100 g"),
        product(335, "Pina Colada 50 g"),
        product(145, "Margarita 50 g"),
        product(135, "Orangecello 50 g"),
        product(151, "Peach Tea 50 g"),
        product(155, "Cola 50 g"),
        product(163, "Pink Lemonade 50 g"),
        product(1387, "Mors 250 g"),
        product(134, "Mors 50 g"),
        product(1360, "Grape Juice 250 g"),
        product(164, "Grape Juice 50 g")
      ]
    },
    dnipro: {
      products: [
        product(1375, "Cinnamon 250 g"),
        product(1364, "Pumpkin Pie 250 g"),
        product(1404, "Easy Needles 250 g"),
        product(1378, "Lemongrass 250 g"),
        product(1365, "Energy 250 g"),
        product(681, "Cinnamon 100 g"),
        product(722, "Pumpkin Pie 100 g"),
        product(710, "Energy 100 g"),
        product(129, "Easy Needles 50 g"),
        product(143, "Lemongrass 50 g"),
        product(683, "Easy Needles 100 g"),
        product(690, "Lemongrass 100 g"),
        product(669, "Cola 100 g")
      ]
    },
    zaporizhzhia: {
      products: [
        product(1405, "Frost Boost 250 g"),
        product(1380, "Mint 250 g"),
        product(1382, "Mango Orange Mint 250 g"),
        product(1414, "Berry Splash 250 g"),
        product(1404, "Easy Needles 250 g"),
        product(684, "Frost Boost 100 g"),
        product(162, "Mint 50 g"),
        product(139, "Berry Splash 50 g"),
        product(717, "Mint 100 g"),
        product(161, "Mango Orange Mint 50 g"),
        product(693, "Mango Orange Mint 100 g"),
        product(1416, "Berry Sorbet 250 g")
      ]
    },
    vinnytsia: {
      products: [
        product(1379, "Lemon 250 g"),
        product(1377, "Lime Crush 250 g"),
        product(1362, "Grenade Crush 250 g"),
        product(1361, "Grape Limeade 250 g"),
        product(157, "Lime Crush 50 g"),
        product(131, "Grenade Crush 50 g"),
        product(142, "Lemon 50 g"),
        product(130, "Grape Limeade 50 g"),
        product(688, "Lemon 100 g"),
        product(691, "Lime Crush 100 g"),
        product(685, "Grenade Crush 100 g"),
        product(686, "Grape Limeade 100 g")
      ]
    },
    zhytomyr: {
      products: [
        product(1406, "Blueberry 250 g"),
        product(1381, "Raspberry 250 g"),
        product(1398, "Currant 250 g"),
        product(1393, "Strawberry 250 g"),
        product(1402, "Pinky Twist 250 g"),
        product(1415, "Triple Berry Fizz 250 g"),
        product(141, "Currant 50 g"),
        product(709, "Pinky Twist 100 g"),
        product(140, "Blueberry 50 g"),
        product(137, "Raspberry 50 g"),
        product(138, "Strawberry 50 g"),
        product(136, "Pinky Twist 50 g"),
        product(160, "Triple Berry Fizz 50 g"),
        product(668, "Blueberry 100 g"),
        product(720, "Raspberry 100 g"),
        product(682, "Currant 100 g"),
        product(711, "Strawberry 100 g"),
        product(712, "Triple Berry Fizz 100 g"),
        product(677, "Berry Splash 100 g")
      ]
    },
    khmelnytskyi: {
      products: [
        product(162, "Mint 50 g"),
        product(156, "Bubble Gum 50 g"),
        product(153, "Pineapple Mango 50 g"),
        product(142, "Lemon 50 g"),
        product(140, "Blueberry 50 g"),
        product(150, "Peach 50 g"),
        product(335, "Pina Colada 50 g"),
        product(159, "Tiramisu 50 g"),
        product(143, "Lemongrass 50 g"),
        product(146, "Melon 50 g"),
        product(160, "Triple Berry Fizz 50 g"),
        product(148, "Melon Watermelon 50 g")
      ]
    },
    poltava: {
      products: [
        product(721, "Pear 100 g"),
        product(1363, "Pear 250 g"),
        product(687, "Green Apple 100 g"),
        product(1368, "Green Apple 250 g"),
        product(702, "Passion Fruit 100 g"),
        product(1383, "Passion Fruit 250 g"),
        product(675, "Banana Cherry 100 g"),
        product(1357, "Banana Cherry 250 g"),
        product(678, "Berry Sorbet 100 g"),
        product(1416, "Berry Sorbet 250 g"),
        product(1410, "Apple Punch 250 g"),
        product(1375, "Cinnamon 250 g"),
        product(1374, "Coconut Shake 250 g"),
        product(1365, "Energy 250 g"),
        product(1405, "Frost Boost 250 g"),
        product(1364, "Pumpkin Pie 250 g"),
        product(1394, "Strawberry Milkshake 250 g"),
        product(1369, "Zhushenka 250 g")
      ]
    },
    cherkasy: {
      products: [
        product(1409, "Melon Blueberry 250 g"),
        product(1371, "Melon Watermelon 250 g"),
        product(1358, "Pineapple Mango 250 g"),
        product(1385, "Passion Orange 250 g"),
        product(1372, "Watermelon Currant 250 g"),
        product(154, "Watermelon Currant 50 g"),
        product(1357, "Banana Cherry 250 g"),
        product(675, "Banana Cherry 100 g"),
        product(147, "Melon Blueberry 50 g"),
        product(148, "Melon Watermelon 50 g"),
        product(153, "Pineapple Mango 50 g"),
        product(149, "Passion Orange 50 g"),
        product(696, "Melon Blueberry 100 g"),
        product(699, "Melon Watermelon 100 g"),
        product(718, "Pineapple Mango 100 g"),
        product(704, "Passion Orange 100 g"),
        product(713, "Watermelon Currant 100 g"),
        product(1384, "Mango 250 g")
      ]
    },
    rivne: {
      products: [
        product(1384, "Mango 250 g"),
        product(1390, "Peach 250 g"),
        product(1366, "Melon 250 g"),
        product(1355, "Pineapple 250 g"),
        product(1370, "Kiwi Bloom 250 g"),
        product(1359, "Cherry Splash 250 g"),
        product(150, "Peach 50 g"),
        product(144, "Mango 50 g"),
        product(146, "Melon 50 g"),
        product(152, "Pineapple 50 g"),
        product(132, "Kiwi Bloom 50 g"),
        product(128, "Cherry Splash 50 g"),
        product(694, "Mango 100 g"),
        product(705, "Peach 100 g"),
        product(697, "Melon 100 g"),
        product(708, "Pineapple 100 g"),
        product(689, "Kiwi Bloom 100 g"),
        product(670, "Cherry Splash 100 g")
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

// `base` limits every product to the landing's section; brands in `excluded` never appear.
export const selectionFilters = (
  { products, fill, fillSort = "recommended" }: LandingSelection,
  base: ListFilters,
  excluded: readonly string[] = []
): SelectionFilters => {
  const ids = products.map(({ id }) => id);
  const shared: ListFilters[] = [
    base,
    { numberOf: { gt: 0 } },
    ...(excluded.length ? [{ brand: { slug: { notIn: [...excluded] } } }] : [])
  ];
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

// Every product the selection can show, for counting it.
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
