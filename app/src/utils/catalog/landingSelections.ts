import type { CitySlug } from "./catalogLandings";
import type { ListFilters } from "./filters";
import productNameWords from "./productNameWords.json";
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

const shafts: SelectionCondition = {
  field: "name",
  operator: "startsWith",
  value: productNameWords.shaft
};

const notShafts: SelectionCondition = {
  field: "name",
  operator: "notContainsi",
  value: productNameWords.shaft.toLowerCase()
};

const packs = (...ids: number[]): SelectionCondition => ({
  field: "odId",
  operator: "in",
  value: ids
});

export const LANDING_SELECTIONS: Record<
  SelectionSectionKey,
  Partial<Record<CitySlug, LandingSelection>>
> = {
  hookah: {
    kyiv: {
      products: [
        product(619, "KARMA 3.0 Black"),
        product(894, "Totem Monolit Ultra"),
        product(628, "Karma 0.1 Epoxy White"),
        product(826, "Totem Idol Full Black"),
        product(625, "KARMA 3.0 Walnut"),
        product(896, "Totem Monolit Ultra Wood Cherry"),
        product(821, "Tiaga Astra Crystal Gold"),
        product(632, "Karma 0.0 Red"),
        product(900, "Totem Monolit Ultra Premium Set"),
        product(652, "Karma 3.0 Mini Black"),
        product(621, "KARMA 3.0 Clear Walnut"),
        product(624, "KARMA 3.0 Mini Line Red"),
        product(636, "Karma 0.0 Black"),
        product(656, "Karma 3.1 Black"),
        product(646, "Karma 1.2 Brown"),
        product(641, "Karma 0.1 Black"),
        product(664, "Karma 3.3 Yellow"),
        product(643, "Karma 1.1 Brown"),
        product(825, "Totem Idol Burned Cherry"),
        product(822, "Tiaga Astra Crystal Silver"),
        product(654, "Karma 3.1 Green"),
        product(929, "Hornet MAX Black"),
        product(940, "Hornet Tube Black"),
        product(587, "GRAMM Solo Black")
      ],
      fill: [
        { field: "price", operator: "gte", value: 5000 },
        { field: "name", operator: "notContainsi", value: "karma 3.0" }
      ],
      fillSort: "expensive"
    },
    kharkiv: {
      products: [
        product(826, "Totem Idol Full Black"),
        product(597, "Yahya Elegance SS 01 Black"),
        product(816, "Tiaga Astra Amethyst"),
        product(808, "Tiaga Iris Black"),
        product(194, "GRAMM SOLO Purple (Silver)"),
        product(788, "Aroma Zulu Black"),
        product(780, "Aroma X-Ray White"),
        product(901, "Hornet A White"),
        product(932, "Hornet Nozzle Black"),
        product(926, "Hornet M490 White"),
        product(894, "Totem Monolit Ultra"),
        product(897, "Totem Monolit Ultra Wood Pure"),
        product(822, "Tiaga Astra Crystal Silver"),
        product(220, "Yahya S200 (Black)"),
        product(918, "Hornet ECO 01"),
        product(610, "Sunrise Classic Wood Black"),
        product(723, "Aroma Classic Black"),
        product(805, "Tiaga Bita Black"),
        product(208, "YAHYA SPRAY (Black)"),
        product(654, "Karma 3.1 Green"),
        product(913, "Hornet Capsule White"),
        product(938, "Hornet Tube White")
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
        product(724, "Aroma Classic White"),
        product(590, "GRAMM Solo Green"),
        product(809, "Tiaga Iris Burgundy"),
        product(903, "Hornet A Blue"),
        product(825, "Totem Idol Burned Cherry"),
        product(611, "Sunrise Classic Wood Brown"),
        product(742, "Aroma X-Ray Mini White"),
        product(638, "Karma 0.1 Green"),
        product(907, "Hornet B Blue"),
        product(911, "Hornet C Blue"),
        product(616, "Sunrise Windskull new Green Rock"),
        product(895, "Totem Monolit Ultra Wood Black"),
        product(894, "Totem Monolit Ultra"),
        product(628, "Karma 0.1 Epoxy White"),
        product(624, "KARMA 3.0 Mini Line Red"),
        product(755, "Aroma Golf White"),
        product(753, "Aroma Delta Black"),
        product(806, "Tiaga Bita Pink"),
        product(817, "Tiaga Astra Silver"),
        product(727, "Aroma Mike Turquoise"),
        product(283, "Gramm ECO mini Light Wood"),
        product(787, "Aroma Zulu Brown")
      ],
      fill: [shafts],
      fillSort: "popular"
    },
    lviv: {
      products: [
        product(739, "Aroma Mini Black"),
        product(291, "Gramm ERA Voyager"),
        product(813, "Tiaga Iris Lilac"),
        product(617, "Sunrise Windskull Lite Black"),
        product(195, "GRAMM SOLO Purple (Black)"),
        product(622, "KARMA 3.0 Clear Brown"),
        product(299, "Gipsy Purple"),
        product(725, "Aroma Mike Grey"),
        product(280, "Gramm ECO mini Black Gold"),
        product(589, "GRAMM Solo Blue"),
        product(820, "Tiaga Astra Crystal Purple"),
        product(818, "Tiaga Astra Gold"),
        product(612, "Sunrise Classic Wood Tesla"),
        product(900, "Totem Monolit Ultra Premium Set"),
        product(826, "Totem Idol Full Black"),
        product(655, "Karma 3.1 Brown"),
        product(645, "Karma 1.2 White"),
        product(631, "Karma 0.0 Yellow"),
        product(781, "Aroma X-Ray Black"),
        product(766, "Aroma Lima Light Brown"),
        product(770, "Aroma Oscar Blue"),
        product(807, "Tiaga Bita Red"),
        product(628, "Karma 0.1 Epoxy White"),
        product(651, "Karma 3.0 Mini Walnut")
      ],
      fill: [{ field: "country", operator: "eq", value: "Ukraine" }],
      fillSort: "popular"
    },
    odesa: {
      products: [
        product(216, "Yahya Smoke"),
        product(190, "GRAMM SOLO (Silver)"),
        product(225, "Yahya Skull (Red)"),
        product(619, "KARMA 3.0 Black"),
        product(179, "YAHYA CAPSULE (Light Blue)"),
        product(213, "Yahya Nozzle (Black)"),
        product(208, "YAHYA SPRAY (Black)"),
        product(245, "Yahya Lotus Click Mini (Red)"),
        product(918, "Hornet ECO 01"),
        product(900, "Totem Monolit Ultra Premium Set"),
        product(620, "KARMA 3.0 Brown"),
        product(172, "YAHYA CAPSULE (Red)"),
        product(187, "YAHYA SKY (Silver)"),
        product(597, "Yahya Elegance SS 01 Black"),
        product(914, "Hornet Capsule Red"),
        product(935, "Hornet Trophy Black"),
        product(933, "Hornet SS01"),
        product(939, "Hornet Tube Red"),
        product(928, "Hornet MAX Red"),
        product(234, "Yahya Stick"),
        product(204, "YAHYA KERNEL MINI (Black)"),
        product(902, "Hornet A Red"),
        product(590, "GRAMM Solo Green")
      ],
      fill: [
        notShafts,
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
        product(904, "Hornet A Yellow"),
        product(614, "Sunrise Windskull new Rock"),
        product(216, "Yahya Smoke"),
        product(819, "Tiaga Astra Crystal Blue"),
        product(754, "Aroma Delta White"),
        product(191, "GRAMM SOLO (Black)"),
        product(908, "Hornet B Yellow"),
        product(912, "Hornet C Yellow"),
        product(915, "Hornet Capsule Black"),
        product(936, "Hornet Trophy Silver"),
        product(930, "Hornet MAX Purple"),
        product(667, "Karma 3.3 Brown"),
        product(178, "YAHYA CAPSULE (Purple)"),
        product(900, "Totem Monolit Ultra Premium Set"),
        product(617, "Sunrise Windskull Lite Black"),
        product(783, "Aroma Yankee White"),
        product(281, "Gramm ECO mini Black Red"),
        product(810, "Tiaga Iris Grey"),
        product(613, "Sunrise Classic Wood White"),
        product(222, "Yahya Skull (Blue)")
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
        product(222, "Yahya Skull (Blue)"),
        product(739, "Aroma Mini Black"),
        product(245, "Yahya Lotus Click Mini (Red)"),
        product(172, "YAHYA CAPSULE (Red)"),
        product(751, "Aroma Charlie Mini White"),
        product(288, "Gramm ERA Alien"),
        product(784, "Aroma Yankee Mini Black"),
        product(741, "Aroma X-Ray Mini Black"),
        product(915, "Hornet Capsule Black"),
        product(918, "Hornet ECO 01"),
        product(917, "Hornet Capsule Blue"),
        product(225, "Yahya Skull (Red)"),
        product(740, "Aroma Mini White"),
        product(244, "Yahya Lotus Click Mini (Blue)"),
        product(179, "YAHYA CAPSULE (Light Blue)"),
        product(752, "Aroma Charlie Mini Black"),
        product(785, "Aroma Yankee Mini White"),
        product(742, "Aroma X-Ray Mini White"),
        product(290, "Gramm ERA Dead Space"),
        product(938, "Hornet Tube White"),
        product(934, "Hornet Tower mini"),
        product(921, "Hornet Ember"),
        product(937, "Hornet Trophy Gold"),
        product(723, "Aroma Classic Black")
      ],
      fill: [
        {
          field: "currentProduct.hookah.height",
          operator: "eq",
          value: "to30"
        },
        { field: "name", operator: "notContainsi", value: "tube" }
      ],
      fillSort: "popular"
    },
    zhytomyr: {
      products: [
        product(904, "Hornet A Yellow"),
        product(820, "Tiaga Astra Crystal Purple"),
        product(906, "Hornet B Red"),
        product(616, "Sunrise Windskull new Green Rock"),
        product(813, "Tiaga Iris Lilac"),
        product(911, "Hornet C Blue"),
        product(289, "Gramm ERA Andromeda"),
        product(631, "Karma 0.0 Yellow"),
        product(809, "Tiaga Iris Burgundy"),
        product(821, "Tiaga Astra Crystal Gold"),
        product(903, "Hornet A Blue"),
        product(617, "Sunrise Windskull Lite Black"),
        product(590, "GRAMM Solo Green"),
        product(633, "Karma 0.0 Green"),
        product(905, "Hornet B White"),
        product(814, "Tiaga Iris Green"),
        product(291, "Gramm ERA Voyager"),
        product(912, "Hornet C Yellow"),
        product(916, "Hornet Capsule Purple"),
        product(819, "Tiaga Astra Crystal Blue"),
        product(589, "GRAMM Solo Blue"),
        product(812, "Tiaga Iris Pink"),
        product(914, "Hornet Capsule Red"),
        product(924, "Hornet Flash Yellow")
      ],
      fill: [
        shafts,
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
        product(625, "KARMA 3.0 Walnut"),
        product(225, "Yahya Skull (Red)"),
        product(726, "Aroma Mike Gold"),
        product(816, "Tiaga Astra Amethyst"),
        product(646, "Karma 1.2 Brown"),
        product(651, "Karma 3.0 Mini Walnut"),
        product(724, "Aroma Classic White"),
        product(293, "Gramm ERA Big Bang"),
        product(900, "Totem Monolit Ultra Premium Set"),
        product(894, "Totem Monolit Ultra"),
        product(808, "Tiaga Iris Black"),
        product(220, "Yahya S200 (Black)"),
        product(822, "Tiaga Astra Crystal Silver"),
        product(645, "Karma 1.2 White"),
        product(177, "YAHYA CAPSULE (White)"),
        product(727, "Aroma Mike Turquoise"),
        product(818, "Tiaga Astra Gold"),
        product(191, "GRAMM SOLO (Black)"),
        product(754, "Aroma Delta White"),
        product(756, "Aroma Golf Black"),
        product(937, "Hornet Trophy Gold"),
        product(825, "Totem Idol Burned Cherry")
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
        product(204, "YAHYA KERNEL MINI (Black)"),
        product(187, "YAHYA SKY (Silver)"),
        product(234, "Yahya Stick"),
        product(194, "GRAMM SOLO Purple (Silver)"),
        product(216, "Yahya Smoke"),
        product(220, "Yahya S200 (Black)"),
        product(227, "Yahya Snake"),
        product(195, "GRAMM SOLO Purple (Black)"),
        product(918, "Hornet ECO 01"),
        product(925, "Hornet Futr"),
        product(931, "Hornet MAX Green"),
        product(936, "Hornet Trophy Silver"),
        product(248, "YAHYA Minimal (Blue)"),
        product(191, "GRAMM SOLO (Black)"),
        product(222, "Yahya Skull (Blue)"),
        product(244, "Yahya Lotus Click Mini (Blue)")
      ],
      fill: [
        notShafts,
        { field: "price", operator: "lte", value: 3000 },
        { field: "brand.slug", operator: "in", value: ["yahya", "gramm"] }
      ],
      fillSort: "popular"
    },
    cherkasy: {
      products: [
        product(636, "Karma 0.0 Black"),
        product(619, "KARMA 3.0 Black"),
        product(208, "YAHYA SPRAY (Black)"),
        product(643, "Karma 1.1 Brown"),
        product(787, "Aroma Zulu Brown"),
        product(655, "Karma 3.1 Brown"),
        product(738, "Aroma Zulu 2.0 Black"),
        product(597, "Yahya Elegance SS 01 Black"),
        product(942, "Hornet Wing"),
        product(900, "Totem Monolit Ultra Premium Set"),
        product(730, "Aroma Mike Coyote"),
        product(933, "Hornet SS01"),
        product(642, "Karma 1.1 White"),
        product(662, "Karma 3.2 Yellow"),
        product(667, "Karma 3.3 Brown"),
        product(621, "KARMA 3.0 Clear Walnut"),
        product(647, "Karma 1.2 Black"),
        product(790, "Aroma Zulu Black Red"),
        product(657, "Karma 3.1 Yellow"),
        product(665, "Karma 3.3 Red"),
        product(190, "GRAMM SOLO (Silver)"),
        product(930, "Hornet MAX Purple"),
        product(932, "Hornet Nozzle Black"),
        product(220, "Yahya S200 (Black)")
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
        product(778, "Aroma Tango Light Brown"),
        product(805, "Tiaga Bita Black"),
        product(611, "Sunrise Classic Wood Brown"),
        product(897, "Totem Monolit Ultra Wood Pure"),
        product(640, "Karma 0.1 Brown"),
        product(283, "Gramm ECO mini Light Wood"),
        product(762, "Aroma Lima Dark Brown"),
        product(825, "Totem Idol Burned Cherry"),
        product(746, "Aroma Bravo Blue"),
        product(772, "Aroma Oscar Light Brown"),
        product(791, "Aroma Zulu Black Yellow"),
        product(635, "Karma 0.0 Blue"),
        product(613, "Sunrise Classic Wood White"),
        product(806, "Tiaga Bita Pink"),
        product(896, "Totem Monolit Ultra Wood Cherry"),
        product(622, "KARMA 3.0 Clear Brown"),
        product(779, "Aroma Tango White"),
        product(826, "Totem Idol Full Black"),
        product(654, "Karma 3.1 Green"),
        product(767, "Aroma Lima Red"),
        product(280, "Gramm ECO mini Black Gold"),
        product(747, "Aroma Bravo Dark Brown"),
        product(770, "Aroma Oscar Blue"),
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
        product(156, "Bubble Gum 50 g"),
        product(158, "Lollipops 50 g"),
        product(127, "Banana Jelly 50 g"),
        product(133, "Morning Flakes 50 g"),
        product(1367, "Bubble Gum 250 g"),
        product(1401, "Lollipops 250 g"),
        product(1356, "Banana Jelly 250 g"),
        product(1395, "Morning Flakes 250 g"),
        product(679, "Bubble Gum 100 g"),
        product(692, "Lollipops 100 g"),
        product(676, "Banana Jelly 100 g"),
        product(698, "Morning Flakes 100 g")
      ],
      fill: [packs(159, 126, 680, 160)],
      fillSort: "popular"
    },
    kharkiv: {
      products: [
        product(138, "Strawberry 50 g"),
        product(163, "Pink Lemonade 50 g"),
        product(128, "Cherry Splash 50 g"),
        product(131, "Grenade Crush 50 g"),
        product(140, "Blueberry 50 g"),
        product(144, "Mango 50 g"),
        product(1393, "Strawberry 250 g"),
        product(1397, "Pink Lemonade 250 g"),
        product(1359, "Cherry Splash 250 g"),
        product(1362, "Grenade Crush 250 g"),
        product(670, "Cherry Splash 100 g"),
        product(685, "Grenade Crush 100 g"),
        product(668, "Blueberry 100 g"),
        product(694, "Mango 100 g"),
        product(711, "Strawberry 100 g"),
        product(706, "Pink Lemonade 100 g")
      ],
      fill: [packs(141, 682, 130, 686)],
      fillSort: "popular"
    },
    lviv: {
      products: [
        product(159, "Tiramisu 50 g"),
        product(126, "Apple Tart 50 g"),
        product(680, "Coconut Shake 100 g"),
        product(674, "Apple Tart 100 g"),
        product(1399, "Tiramisu 250 g"),
        product(1411, "Apple Tart 250 g"),
        product(1374, "Coconut Shake 250 g"),
        product(127, "Banana Jelly 50 g"),
        product(676, "Banana Jelly 100 g"),
        product(678, "Berry Sorbet 100 g"),
        product(133, "Morning Flakes 50 g"),
        product(716, "Zhushenka 100 g"),
        product(1369, "Zhushenka 250 g"),
        product(715, "Strawberry Milkshake 100 g"),
        product(1394, "Strawberry Milkshake 250 g"),
        product(714, "Tiramisu 100 g")
      ],
      fill: [packs(722, 698, 681)],
      fillSort: "popular"
    },
    odesa: {
      products: [
        product(335, "Pina Colada 50 g"),
        product(145, "Margarita 50 g"),
        product(135, "Orangecello 50 g"),
        product(151, "Peach Tea 50 g"),
        product(1373, "Pina Colada 250 g"),
        product(1386, "Margarita 250 g"),
        product(1389, "Orangecello 250 g"),
        product(1392, "Peach Tea 250 g"),
        product(155, "Cola 50 g"),
        product(163, "Pink Lemonade 50 g"),
        product(671, "Apple Punch 100 g"),
        product(134, "Mors 50 g"),
        product(164, "Grape Juice 50 g"),
        product(1376, "Cola 250 g"),
        product(1397, "Pink Lemonade 250 g"),
        product(1410, "Apple Punch 250 g"),
        product(1387, "Mors 250 g"),
        product(1360, "Grape Juice 250 g")
      ],
      fill: [packs(707, 695, 701, 703, 669, 706, 700, 719)],
      fillSort: "popular"
    },
    dnipro: {
      products: [
        product(129, "Easy Needles 50 g"),
        product(143, "Lemongrass 50 g"),
        product(681, "Cinnamon 100 g"),
        product(683, "Easy Needles 100 g"),
        product(1375, "Cinnamon 250 g"),
        product(1404, "Easy Needles 250 g"),
        product(1378, "Lemongrass 250 g"),
        product(690, "Lemongrass 100 g"),
        product(722, "Pumpkin Pie 100 g"),
        product(1364, "Pumpkin Pie 250 g"),
        product(669, "Cola 100 g"),
        product(710, "Energy 100 g"),
        product(1365, "Energy 250 g")
      ],
      fill: [packs(155)],
      fillSort: "popular"
    },
    zaporizhzhia: {
      products: [
        product(162, "Mint 50 g"),
        product(684, "Frost Boost 100 g"),
        product(161, "Mango Orange Mint 50 g"),
        product(129, "Easy Needles 50 g"),
        product(1405, "Frost Boost 250 g"),
        product(1380, "Mint 250 g"),
        product(1382, "Mango Orange Mint 250 g"),
        product(1404, "Easy Needles 250 g"),
        product(693, "Mango Orange Mint 100 g"),
        product(683, "Easy Needles 100 g"),
        product(139, "Berry Splash 50 g"),
        product(1414, "Berry Splash 250 g"),
        product(678, "Berry Sorbet 100 g"),
        product(1416, "Berry Sorbet 250 g"),
        product(717, "Mint 100 g")
      ],
      fill: [packs(158, 677)],
      fillSort: "popular"
    },
    vinnytsia: {
      products: [
        product(157, "Lime Crush 50 g"),
        product(131, "Grenade Crush 50 g"),
        product(142, "Lemon 50 g"),
        product(130, "Grape Limeade 50 g"),
        product(1377, "Lime Crush 250 g"),
        product(1362, "Grenade Crush 250 g"),
        product(1379, "Lemon 250 g"),
        product(1361, "Grape Limeade 250 g"),
        product(691, "Lime Crush 100 g"),
        product(685, "Grenade Crush 100 g"),
        product(688, "Lemon 100 g"),
        product(686, "Grape Limeade 100 g")
      ],
      fill: [packs(163, 135, 149)],
      fillSort: "popular"
    },
    zhytomyr: {
      products: [
        product(141, "Currant 50 g"),
        product(140, "Blueberry 50 g"),
        product(137, "Raspberry 50 g"),
        product(138, "Strawberry 50 g"),
        product(136, "Pinky Twist 50 g"),
        product(160, "Triple Berry Fizz 50 g"),
        product(1398, "Currant 250 g"),
        product(1406, "Blueberry 250 g"),
        product(1381, "Raspberry 250 g"),
        product(1393, "Strawberry 250 g"),
        product(1402, "Pinky Twist 250 g"),
        product(1415, "Triple Berry Fizz 250 g"),
        product(668, "Blueberry 100 g"),
        product(682, "Currant 100 g"),
        product(677, "Berry Splash 100 g"),
        product(709, "Pinky Twist 100 g"),
        product(720, "Raspberry 100 g"),
        product(711, "Strawberry 100 g"),
        product(712, "Triple Berry Fizz 100 g")
      ],
      fill: [packs(139, 678, 134)],
      fillSort: "popular"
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
      ],
      fill: [packs(158, 133, 144, 128)],
      fillSort: "popular"
    },
    poltava: {
      products: [
        product(687, "Green Apple 100 g"),
        product(1368, "Green Apple 250 g"),
        product(675, "Banana Cherry 100 g"),
        product(1357, "Banana Cherry 250 g"),
        product(678, "Berry Sorbet 100 g"),
        product(1416, "Berry Sorbet 250 g"),
        product(671, "Apple Punch 100 g"),
        product(1410, "Apple Punch 250 g"),
        product(721, "Pear 100 g"),
        product(1363, "Pear 250 g"),
        product(681, "Cinnamon 100 g"),
        product(1375, "Cinnamon 250 g"),
        product(680, "Coconut Shake 100 g"),
        product(1374, "Coconut Shake 250 g"),
        product(684, "Frost Boost 100 g"),
        product(1405, "Frost Boost 250 g"),
        product(702, "Passion Fruit 100 g"),
        product(1383, "Passion Fruit 250 g"),
        product(722, "Pumpkin Pie 100 g"),
        product(1364, "Pumpkin Pie 250 g"),
        product(716, "Zhushenka 100 g"),
        product(1369, "Zhushenka 250 g")
      ],
      fill: [packs(710, 715)],
      fillSort: "popular"
    },
    cherkasy: {
      products: [
        product(147, "Melon Blueberry 50 g"),
        product(148, "Melon Watermelon 50 g"),
        product(153, "Pineapple Mango 50 g"),
        product(149, "Passion Orange 50 g"),
        product(154, "Watermelon Currant 50 g"),
        product(1409, "Melon Blueberry 250 g"),
        product(1371, "Melon Watermelon 250 g"),
        product(1358, "Pineapple Mango 250 g"),
        product(1385, "Passion Orange 250 g"),
        product(1372, "Watermelon Currant 250 g"),
        product(675, "Banana Cherry 100 g"),
        product(1357, "Banana Cherry 250 g"),
        product(130, "Grape Limeade 50 g"),
        product(696, "Melon Blueberry 100 g"),
        product(699, "Melon Watermelon 100 g"),
        product(718, "Pineapple Mango 100 g"),
        product(704, "Passion Orange 100 g"),
        product(713, "Watermelon Currant 100 g"),
        product(1384, "Mango 250 g")
      ],
      fill: [packs(686)],
      fillSort: "popular"
    },
    rivne: {
      products: [
        product(144, "Mango 50 g"),
        product(150, "Peach 50 g"),
        product(146, "Melon 50 g"),
        product(152, "Pineapple 50 g"),
        product(132, "Kiwi Bloom 50 g"),
        product(128, "Cherry Splash 50 g"),
        product(1384, "Mango 250 g"),
        product(1390, "Peach 250 g"),
        product(1366, "Melon 250 g"),
        product(1355, "Pineapple 250 g"),
        product(1370, "Kiwi Bloom 250 g"),
        product(1359, "Cherry Splash 250 g"),
        product(694, "Mango 100 g"),
        product(697, "Melon 100 g"),
        product(689, "Kiwi Bloom 100 g"),
        product(670, "Cherry Splash 100 g"),
        product(705, "Peach 100 g"),
        product(708, "Pineapple 100 g")
      ],
      fill: [packs(687, 721)],
      fillSort: "popular"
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
