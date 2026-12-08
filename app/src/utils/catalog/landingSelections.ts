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
    | "startsWith";
  value: string | number | boolean | readonly (string | number)[];
}

export interface LandingSelection {
  // Product odIds in display order; the name only labels the entry.
  products: readonly { id: number; name: string }[];
  // Conditions, all of them together, for the products added after the listed ones.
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
        product(625, "KARMA 3.0 Walnut"),
        product(900, "Totem Monolit Ultra Premium Set"),
        product(894, "Totem Monolit Ultra"),
        product(897, "Totem Monolit Ultra Wood Pure"),
        product(649, "Karma 3.0 Brown"),
        product(664, "Karma 3.3 Yellow"),
        product(628, "Karma 0.1 Epoxy White"),
        product(646, "Karma 1.2 Brown"),
        product(587, "GRAMM Solo Black"),
        product(928, "Hornet MAX Red"),
        product(941, "Hornet Tube Blue")
      ],
      fill: [{ field: "price", operator: "gte", value: 5000 }],
      fillSort: "cheap"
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

// The listed products in their order, then the fill-up; never the section's own listing.
export const orderSelection = <P extends SelectionProduct>(
  ids: readonly number[],
  picked: P[] = [],
  fill: P[] = []
) => {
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
  ].slice(0, SELECTION_SIZE);
};
