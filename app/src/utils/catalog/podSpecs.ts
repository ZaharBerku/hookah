export type SpecRow = { key: string; value: string };

type SpecValue = string | number | boolean | null;

export type PodSpecs = Partial<
  Record<
    | "batteryMah"
    | "powerW"
    | "cartridgeMl"
    | "resistanceOhm"
    | "supportedOhm"
    | "activation"
    | "screen"
    | "airflow"
    | "drawType"
    | "charging"
    | "series"
    | "compatibleSeries"
    | "kit",
    SpecValue
  >
>;

type Dictionary = Record<string, any>;

type CardUnits = { mah: string; w: string; ml: string; ohm: string };

const present = (value: unknown): value is string | number | boolean =>
  value !== null && value !== undefined && value !== "";

const decimal = (value: number | string) => String(value).replace(".", ",");

const withUnit = (value: number | string, unit: string) =>
  `${decimal(value)} ${unit}`;

export const podSpecRows = (
  pod: PodSpecs | null | undefined,
  texts: { specs: unknown; units: unknown },
  _locale: "uk" | "ru"
): SpecRow[] => {
  if (!pod) return [];
  const specs = texts.specs as Dictionary;
  const units = texts.units as Dictionary;
  const labels = specs.labels as Dictionary;
  const values = specs.values as Dictionary;
  const rows: SpecRow[] = [];
  const add = (
    field: keyof PodSpecs,
    format: (value: any) => string,
    label: string = field
  ) => {
    const value = pod[field];
    if (present(value)) rows.push({ key: labels[label], value: format(value) });
  };
  const enumValue = (group: string) => (value: string) =>
    values[group]?.[value] ?? value;
  const flag = (value: boolean) => (value ? specs.yes : specs.no);

  add("batteryMah", (v) => withUnit(v, units.mah), "battery");
  add("powerW", (v) => withUnit(v, units.w), "power");
  add("cartridgeMl", (v) => withUnit(v, units.ml));
  add("resistanceOhm", (v) => withUnit(v, units.ohm));
  add("supportedOhm", (v) => withUnit(v, units.ohm));
  add("activation", enumValue("activation"));
  add("screen", flag);
  add("airflow", flag);
  add("drawType", enumValue("drawType"));
  add("charging", enumValue("charging"));
  add("compatibleSeries", enumValue("series"));
  add("kit", String);
  return rows;
};

export const withSpecRows = <T extends { details?: SpecRow[] | null }>(
  product: T,
  rows: SpecRow[]
): T => {
  const typed = new Set(rows.map((row) => row.key));
  const rest = (product.details ?? []).filter((row) => !typed.has(row.key));
  return { ...product, details: [...rows, ...rest] };
};

const cardPod = (attributes: unknown): PodSpecs | undefined => {
  const components = (attributes as { product?: unknown } | null | undefined)
    ?.product;
  if (!Array.isArray(components)) return undefined;
  return components.find(
    (component) =>
      component && typeof component === "object" && "pod" in component
  )?.pod?.data?.attributes;
};

export const hasCardPodLine = (attributes: unknown) => {
  const pod = cardPod(attributes);
  return Boolean(
    pod &&
      [pod.batteryMah, pod.powerW, pod.resistanceOhm, pod.cartridgeMl].some(
        present
      )
  );
};

export const podCardLine = (
  attributes: unknown,
  units: CardUnits
): string | undefined => {
  const pod = cardPod(attributes);
  if (!pod) return undefined;
  const parts: string[] = [];
  const push = (value: unknown, unit: string) => {
    if (present(value)) parts.push(withUnit(value as number, unit));
  };
  push(pod.batteryMah, units.mah);
  push(pod.powerW, units.w);
  push(pod.resistanceOhm, units.ohm);
  push(pod.cartridgeMl, units.ml);
  return parts.length ? parts.join(" · ") : undefined;
};
