import { calculeteAmountWithDiscount } from "../helpers/calculeteAmountWithDiscount";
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

export const SELECTION_GROUPS = ["assembled", "shafts"] as const;

export type SelectionGroupKey = (typeof SELECTION_GROUPS)[number];

export interface SelectionRule {
  minUnits: number;
  conditions: readonly SelectionCondition[];
  // Hookahs sold whole come first, then shafts; both take the most liked model of each price band in turn.
  groups: Record<SelectionGroupKey, { size: number; perBrand: number }>;
  priceBands: readonly number[];
}

export interface LandingSelection {
  // Product odIds in display order; the name only labels the entry.
  products: readonly { id: number; name: string }[];
  // Conditions, all together, for products that take the place of sold-out listed ones.
  fill?: readonly SelectionCondition[];
  fillSort?: SortOption;
  rule?: SelectionRule;
}

export type SelectionSectionKey = "swipe" | "pod";

const product = (id: number, name: string) => ({ id, name });

const packs = (...ids: number[]): SelectionCondition => ({
  field: "odId",
  operator: "in",
  value: ids
});

export const THIN_STOCK_BRANDS = [
  "moze",
  "amotion",
  "storm",
  "adalya",
  "replica"
] as const;

export const HOOKAH_CITY_RULE: SelectionRule = {
  minUnits: FILL_MIN_UNITS,
  conditions: [
    { field: "brand.slug", operator: "notIn", value: THIN_STOCK_BRANDS },
    { field: "name", operator: "notContainsi", value: "monolit optima" }
  ],
  groups: {
    assembled: { size: 12, perBrand: 4 },
    shafts: { size: 8, perBrand: 2 }
  },
  priceBands: [1500, 3000, 6000]
};

export const HOOKAH_CITY_SELECTION: LandingSelection = {
  products: [],
  rule: HOOKAH_CITY_RULE
};

export const LANDING_SELECTIONS: Record<
  SelectionSectionKey,
  Partial<Record<CitySlug, LandingSelection>>
> = {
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
  },
  pod: {
    kyiv: {
      products: [
        product(2370, "Eco Nano 2 Cali Blue"),
        product(2378, "Eco Nano Pro Silver"),
        product(2359, "ELFX black"),
        product(2360, "Galaxy S360 Ignite"),
        product(2362, "Galaxy T360 Lava"),
        product(2358, "ELFX purple"),
        product(2361, "Galaxy S360 Mystic"),
        product(2363, "Galaxy T360 Ocean"),
        product(2365, "Eco Nano 2 Sunkissed Amber"),
        product(2373, "Eco Nano Pro Coral Red")
      ]
    },
    kharkiv: {
      products: [
        product(2377, "Eco Nano Pro Sakura Pink"),
        product(2366, "Eco Nano 2 Sky Blue"),
        product(2359, "ELFX black"),
        product(2372, "Eco Nano Pro Coffee Brown"),
        product(2364, "Eco Nano 2 Night Dark"),
        product(2357, "ELFX blue"),
        product(2375, "Eco Nano Pro Gunmetal"),
        product(2367, "Eco Nano 2 Pristine White"),
        product(2358, "ELFX purple"),
        product(2374, "Eco Nano Pro Emerald Green"),
        product(2369, "Eco Nano 2 Misty Green"),
        product(2355, "ELFX white"),
        product(2376, "Eco Nano Pro Ocean Blue"),
        product(2368, "Eco Nano 2 Mistic Purple"),
        product(2356, "ELFX pink"),
        product(2378, "Eco Nano Pro Silver"),
        product(2371, "Eco Nano 2 Blossom Pink"),
        product(2373, "Eco Nano Pro Coral Red"),
        product(2370, "Eco Nano 2 Cali Blue"),
        product(2365, "Eco Nano 2 Sunkissed Amber")
      ]
    },
    odesa: {
      products: [
        product(2355, "ELFX white"),
        product(2371, "Eco Nano 2 Blossom Pink"),
        product(2357, "ELFX blue"),
        product(2366, "Eco Nano 2 Sky Blue"),
        product(2356, "ELFX pink"),
        product(2367, "Eco Nano 2 Pristine White"),
        product(2359, "ELFX black"),
        product(2364, "Eco Nano 2 Night Dark"),
        product(2358, "ELFX purple"),
        product(2368, "Eco Nano 2 Mistic Purple"),
        product(2369, "Eco Nano 2 Misty Green"),
        product(2370, "Eco Nano 2 Cali Blue"),
        product(2365, "Eco Nano 2 Sunkissed Amber")
      ]
    },
    dnipro: {
      products: [
        product(2363, "Galaxy T360 Ocean"),
        product(2375, "Eco Nano Pro Gunmetal"),
        product(2357, "ELFX blue"),
        product(2360, "Galaxy S360 Ignite"),
        product(2374, "Eco Nano Pro Emerald Green"),
        product(2359, "ELFX black"),
        product(2362, "Galaxy T360 Lava"),
        product(2376, "Eco Nano Pro Ocean Blue"),
        product(2355, "ELFX white"),
        product(2361, "Galaxy S360 Mystic"),
        product(2372, "Eco Nano Pro Coffee Brown"),
        product(2358, "ELFX purple"),
        product(2373, "Eco Nano Pro Coral Red"),
        product(2356, "ELFX pink"),
        product(2377, "Eco Nano Pro Sakura Pink"),
        product(2378, "Eco Nano Pro Silver")
      ]
    },
    lviv: {
      products: [
        product(2361, "Galaxy S360 Mystic"),
        product(2360, "Galaxy S360 Ignite"),
        product(2363, "Galaxy T360 Ocean"),
        product(2362, "Galaxy T360 Lava"),
        product(2364, "Eco Nano 2 Night Dark"),
        product(2376, "Eco Nano Pro Ocean Blue"),
        product(2369, "Eco Nano 2 Misty Green"),
        product(2372, "Eco Nano Pro Coffee Brown"),
        product(2365, "Eco Nano 2 Sunkissed Amber"),
        product(2375, "Eco Nano Pro Gunmetal"),
        product(2367, "Eco Nano 2 Pristine White"),
        product(2378, "Eco Nano Pro Silver"),
        product(2370, "Eco Nano 2 Cali Blue"),
        product(2374, "Eco Nano Pro Emerald Green"),
        product(2366, "Eco Nano 2 Sky Blue"),
        product(2373, "Eco Nano Pro Coral Red"),
        product(2368, "Eco Nano 2 Mistic Purple"),
        product(2377, "Eco Nano Pro Sakura Pink"),
        product(2371, "Eco Nano 2 Blossom Pink")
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
  candidates: ListFilters | null;
  inStock: ListFilters;
}

export const selectionFilters = (
  { products, fill, fillSort = "recommended", rule }: LandingSelection,
  base: ListFilters,
  excluded: readonly string[] = [],
  ruleIds?: readonly number[]
): SelectionFilters => {
  const ids = ruleIds ? [...ruleIds] : products.map(({ id }) => id);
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
    sort: sortFields(fillSort),
    candidates: rule
      ? {
          and: [
            ...shared,
            { numberOf: { gte: rule.minUnits } },
            ...rule.conditions.map(condition)
          ]
        }
      : null,
    inStock: { and: shared }
  };
};

export const selectionCountFilters = ({
  picked,
  fill,
  candidates
}: SelectionFilters) => {
  const parts = [picked, fill, candidates].filter(Boolean) as ListFilters[];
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

export interface CandidateProduct {
  attributes: {
    odId: number;
    productOdId?: number | null;
    name?: string | null;
    price?: number | null;
    discount?: number | null;
    likes?: number | null;
    brand?: { data?: { attributes?: { slug?: string | null } } | null } | null;
  };
}

export const isShaftName = (name?: string | null) =>
  (name ?? "").toLowerCase().startsWith(productNameWords.shaft.toLowerCase());

export const shownPrice = ({ attributes }: CandidateProduct) =>
  calculeteAmountWithDiscount(
    Number(attributes.price) || 0,
    Number(attributes.discount) || 0
  );

const byPopularity = (a: CandidateProduct, b: CandidateProduct) =>
  (b.attributes.likes ?? 0) - (a.attributes.likes ?? 0) ||
  b.attributes.odId - a.attributes.odId;

const pickGroup = (
  ranked: CandidateProduct[],
  { size, perBrand }: SelectionRule["groups"][SelectionGroupKey],
  bands: readonly number[]
) => {
  const queues: CandidateProduct[][] = Array.from(
    { length: bands.length + 1 },
    () => []
  );
  for (const product of ranked) {
    const band = bands.findIndex((top) => shownPrice(product) <= top);
    queues[band < 0 ? bands.length : band].push(product);
  }
  const brandOf = ({ attributes }: CandidateProduct) =>
    attributes.brand?.data?.attributes?.slug ?? `#${attributes.odId}`;
  const brands = new Map<string, number>();
  const picked: CandidateProduct[] = [];
  let added = true;
  while (added && picked.length < size) {
    added = false;
    for (const queue of queues) {
      if (picked.length >= size) break;
      const index = queue.findIndex(
        (product) => (brands.get(brandOf(product)) ?? 0) < perBrand
      );
      if (index < 0) continue;
      const [product] = queue.splice(index, 1);
      picked.push(product);
      brands.set(brandOf(product), (brands.get(brandOf(product)) ?? 0) + 1);
      added = true;
    }
  }
  return picked
    .sort((a, b) => shownPrice(a) - shownPrice(b) || byPopularity(a, b))
    .map(({ attributes }) => attributes.odId);
};

// Ranks by the primary locale only, so both locales show the same products.
export const ruleSelection = (
  rule: SelectionRule,
  primary: readonly CandidateProduct[],
  secondaryIds: readonly number[]
): Record<SelectionGroupKey, number[]> => {
  const inBoth = new Set(secondaryIds);
  const models = new Set<string>();
  const groups: Record<SelectionGroupKey, CandidateProduct[]> = {
    assembled: [],
    shafts: []
  };
  for (const product of [...primary].sort(byPopularity)) {
    const { odId, productOdId, name } = product.attributes;
    const model = productOdId ? `m${productOdId}` : `p${odId}`;
    if (!inBoth.has(odId) || models.has(model) || !(shownPrice(product) > 0))
      continue;
    models.add(model);
    groups[isShaftName(name) ? "shafts" : "assembled"].push(product);
  }
  return {
    assembled: pickGroup(
      groups.assembled,
      rule.groups.assembled,
      rule.priceBands
    ),
    shafts: pickGroup(groups.shafts, rule.groups.shafts, rule.priceBands)
  };
};
