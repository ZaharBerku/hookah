import recorded from "./cityDelivery.json";

export interface CityDeliveryFacts {
  recordedAt: string;
  parcel: { weight: number; cost: number };
  days: { branch: number; courier: number };
  price: { branch: number; courier: number };
  branches: number;
  cargoBranches: number;
  postomats: number;
}

type Recorded = {
  recordedAt: string;
  parcels: Record<string, { weight: number; cost: number }>;
  cities: Record<
    string,
    {
      days: { branch: number; courier: number };
      prices: Record<string, { branch: number; courier: number }>;
      branches: number;
      cargoBranches: number;
      postomats: number;
    }
  >;
};

const DATA = recorded as Recorded;

export const cityDeliveryOf = (
  section: string,
  city: string
): CityDeliveryFacts | undefined => {
  const parcel = DATA.parcels[section];
  const facts = DATA.cities[city];
  const price = facts?.prices[section];
  if (!parcel || !facts || !price) return;
  const { days, branches, cargoBranches, postomats } = facts;
  return {
    recordedAt: DATA.recordedAt,
    parcel,
    days,
    price,
    branches,
    cargoBranches,
    postomats
  };
};

type CityForms = { name: string; in: string; into: string };

type DeliveryTexts = {
  title: string;
  dayForms: [string, string, string];
  nextDay: string;
  sent: string;
  term: string;
  courierTerm: string;
  branch: string;
  courier: string;
  points: string;
  adults: string;
  note: string;
  sameCity: string;
  and: string;
  sections: Record<string, string>;
  Cities: Record<string, CityForms>;
};

const fill = (text: string, values: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match
  );

const pluralIndex = (count: number) => {
  const tens = count % 100;
  const ones = count % 10;
  if (ones === 1 && tens !== 11) return 0;
  if (ones >= 2 && ones <= 4 && (tens < 12 || tens > 14)) return 1;
  return 2;
};

const days = (texts: DeliveryTexts, count: number) =>
  `${count} ${texts.dayForms[pluralIndex(count)]}`;

const term = (texts: DeliveryTexts, count: number) =>
  count === 1 ? texts.nextDay : days(texts, count);

const money = (value: number) => String(Math.round(value));

const decimal = (value: number) => String(value).replace(".", ",");

const shortDate = (iso: string) => iso.split("-").reverse().join(".");

const deliveryTexts = (messages: unknown) => {
  const texts = (messages as { CityDelivery?: unknown })?.CityDelivery;
  return texts && typeof texts === "object"
    ? (texts as DeliveryTexts)
    : undefined;
};

export const cityForms = (
  messages: unknown,
  city: string
): CityForms | undefined => deliveryTexts(messages)?.Cities?.[city];

export interface CityDeliveryBlock {
  title: string;
  items: string[];
  note: string;
}

export const cityDeliveryBlock = (
  messages: unknown,
  section: string,
  city: string,
  { adultsOnly = false } = {}
): CityDeliveryBlock | undefined => {
  const texts = deliveryTexts(messages);
  const forms = texts?.Cities?.[city];
  const facts = cityDeliveryOf(section, city);
  if (!texts || !forms || !facts) return;
  const values = { in: forms.in, into: forms.into };
  const courierDays =
    facts.days.courier === facts.days.branch
      ? ""
      : fill(texts.courierTerm, { days: term(texts, facts.days.courier) });
  return {
    title: fill(texts.title, values),
    items: [
      texts.sent,
      fill(texts.term, { days: term(texts, facts.days.branch) }),
      fill(texts.branch, { price: money(facts.price.branch) }),
      fill(texts.courier, {
        price: money(facts.price.courier),
        courierTerm: courierDays
      }),
      fill(texts.points, {
        ...values,
        branches: facts.branches,
        cargo: facts.cargoBranches,
        postomats: facts.postomats
      }),
      ...(adultsOnly ? [texts.adults] : [])
    ],
    note: fill(texts.note, {
      ...values,
      weight: decimal(facts.parcel.weight),
      cost: facts.parcel.cost,
      date: shortDate(facts.recordedAt)
    })
  };
};

// One sentence linking the same city's pages in other sections.
export const sameCityText = (
  messages: unknown,
  city: string,
  links: readonly { section: string; href: string }[]
) => {
  const texts = deliveryTexts(messages);
  const forms = texts?.Cities?.[city];
  if (!texts || !forms) return;
  const items = links.flatMap(({ section, href }) =>
    texts.sections?.[section] ? [`[${texts.sections[section]}](${href})`] : []
  );
  if (!items.length) return;
  const joined =
    items.length > 1
      ? `${items.slice(0, -1).join(", ")} ${texts.and} ${items.at(-1)}`
      : items[0];
  return fill(texts.sameCity, { into: forms.into, links: joined });
};

const fillDeep = (node: unknown, values: Record<string, string>): unknown => {
  if (typeof node === "string") return fill(node, values);
  if (Array.isArray(node)) return node.map((item) => fillDeep(item, values));
  if (node && typeof node === "object")
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [key, fillDeep(value, values)])
    );
  return node;
};

// City texts quote the recorded facts through {placeholders}, so a new recording updates them.
export const withDeliveryFacts = <T>(
  messages: unknown,
  entry: T,
  section: string,
  city: string
): T => {
  const texts = deliveryTexts(messages);
  const facts = cityDeliveryOf(section, city);
  if (!texts || !facts) return entry;
  return fillDeep(entry, {
    days: days(texts, facts.days.branch),
    courierDays: days(texts, facts.days.courier),
    branchPrice: money(facts.price.branch),
    courierPrice: money(facts.price.courier),
    courierExtra: money(facts.price.courier - facts.price.branch),
    branches: String(facts.branches),
    cargo: String(facts.cargoBranches),
    postomats: String(facts.postomats),
    weight: decimal(facts.parcel.weight),
    cost: String(facts.parcel.cost)
  }) as T;
};
