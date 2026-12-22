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
      recordedAt?: string;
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
    recordedAt: facts.recordedAt ?? DATA.recordedAt,
    parcel,
    days,
    price,
    branches,
    cargoBranches,
    postomats
  };
};

type CityForms = { name: string; of: string; in: string; into: string };

type DeliveryTexts = {
  title: string;
  dayForms: [string, string, string];
  nextDay: string;
  inDays: string;
  sent: string;
  branch: string;
  courier: string;
  points: string;
  adults: string;
  note: string;
  tariffNote: string;
  selectionHeading: string;
  reviewsHeading: string;
  sameCity: string;
  and: string;
  // Noun forms for one, a few and many, keyed by the "many" form the texts write after a count.
  countForms: Record<
    string,
    { nominative: [string, string, string]; genitive: [string, string, string] }
  >;
  // A count after these words takes the genitive, and so does a count joined to it by a conjunction.
  genitiveAfter: string[];
  conjunctions: string[];
  sections: Record<string, string>;
  all: Record<string, string>;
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
  `${count > 1 ? "1–" : ""}${count} ${texts.dayForms[pluralIndex(count)]}`;

const term = (texts: DeliveryTexts, count: number) =>
  count === 1 ? texts.nextDay : fill(texts.inDays, { days: count });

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
  { adultsOnly = false, linkedInFaq = false } = {}
): CityDeliveryBlock | undefined => {
  const texts = deliveryTexts(messages);
  const forms = texts?.Cities?.[city];
  const facts = cityDeliveryOf(section, city);
  if (!texts || !forms || !facts) return;
  const values = { in: forms.in, into: forms.into };
  return {
    title: fill(texts.title, values),
    items: [
      texts.sent,
      fill(texts.branch, {
        price: money(facts.price.branch),
        term: term(texts, facts.days.branch)
      }),
      fill(texts.courier, {
        price: money(facts.price.courier),
        term: term(texts, facts.days.courier)
      }),
      fill(texts.points, {
        ...values,
        branches: facts.branches,
        postomats: facts.postomats
      }),
      ...(adultsOnly ? [texts.adults] : [])
    ],
    note: fill(linkedInFaq ? texts.tariffNote : texts.note, {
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

const agree = (text: string, texts: DeliveryTexts) => {
  let genitive = false;
  return text.replace(
    /([.!?;:]\s*)|(\p{L}+\s)?(\d+) (\p{L}+)/gu,
    (match, stop, before: string | undefined, count: string, noun: string) => {
      if (stop) {
        genitive = false;
        return match;
      }
      const forms = texts.countForms?.[noun];
      if (!forms) return match;
      const word = before?.trim().toLowerCase() ?? "";
      genitive =
        texts.genitiveAfter.includes(word) ||
        (genitive && texts.conjunctions.includes(word));
      const form = (genitive ? forms.genitive : forms.nominative)[
        pluralIndex(Number(count))
      ];
      return `${before ?? ""}${count} ${form}`;
    }
  );
};

const agreeDeep = (node: unknown, texts: DeliveryTexts): unknown => {
  if (typeof node === "string") return agree(node, texts);
  if (Array.isArray(node)) return node.map((item) => agreeDeep(item, texts));
  if (node && typeof node === "object")
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [key, agreeDeep(value, texts)])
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
  const filled = fillDeep(entry, {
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
  });
  return agreeDeep(filled, texts) as T;
};

// The neutral heading line over a city's selection and the label of the link to the whole section.
export const citySelectionTexts = (
  messages: unknown,
  section: string,
  city: string
) => {
  const texts = deliveryTexts(messages);
  const forms = texts?.Cities?.[city];
  const all = texts?.all?.[section];
  if (!texts || !forms || !all) return;
  return {
    heading: fill(texts.selectionHeading, { of: forms.of }),
    all
  };
};

export const cityReviewsHeading = (messages: unknown, city: string) => {
  const texts = deliveryTexts(messages);
  const forms = texts?.Cities?.[city];
  return texts && forms
    ? fill(texts.reviewsHeading, { of: forms.of })
    : undefined;
};
