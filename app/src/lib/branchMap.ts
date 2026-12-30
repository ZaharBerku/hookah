export const BRANCH_MAP_SDK =
  "https://integration-widget.novapost.com/sdk.min.js";

const BRANCH_LIMIT = 300;
const REF = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MapDivision = {
  name?: string;
  shortName?: string;
  displayAddress?: string;
  address?: string;
  externalId?: unknown;
  addressParts?: { city?: string; region?: string };
};

export type Settlement = {
  Present: string;
  MainDescription: string;
  Area: string;
  Ref: string;
  DeliveryCity: string;
};

export type City = {
  label: string;
  value: string;
  deliveryCity: string;
  name: string;
  area: string;
  unverified?: true;
};

const clean = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

const isRef = (value: unknown): value is string =>
  typeof value === "string" && REF.test(value);

export const branchLabel = (division: MapDivision): string =>
  (
    clean(division.name) ||
    [clean(division.shortName), clean(division.displayAddress)]
      .filter(Boolean)
      .join(", ")
  ).slice(0, BRANCH_LIMIT);

export const branchRef = (division: MapDivision): string | null =>
  isRef(division.externalId) ? division.externalId : null;

export const branchCity = (division: MapDivision): string => {
  const city = clean(division.addressParts?.city);
  const region = clean(division.addressParts?.region);
  return city && region ? `${city}, ${region}` : city;
};

export const settlementCity = (record: unknown): City | null => {
  if (typeof record !== "object" || record === null) return null;
  const branch = record as Record<string, unknown>;
  const name = clean(branch.SettlementDescription);
  if (!isRef(branch.SettlementRef) || !isRef(branch.CityRef) || !name) {
    return null;
  }
  const area = clean(branch.SettlementAreaDescription);
  return {
    label: [
      [clean(branch.SettlementTypeDescription), name].filter(Boolean).join(" "),
      clean(branch.SettlementRegionsDescription),
      area
    ]
      .filter(Boolean)
      .join(", "),
    value: branch.SettlementRef,
    deliveryCity: branch.CityRef,
    name,
    area
  };
};

export const cityOf = (settlement: Settlement): City => ({
  label: settlement.Present,
  value: settlement.Ref,
  deliveryCity: settlement.DeliveryCity,
  name: settlement.MainDescription,
  area: settlement.Area
});

const areaName = (area: string) =>
  clean(area)
    .replace(/\s+\u043e\u0431\u043b(?:\.|\u0430\u0441\u0442\u044c)$/iu, "")
    .toLowerCase();

export function listedMapCity(city: City, matches: Settlement[]): City | null {
  const exact = matches.filter((row) => row.DeliveryCity === city.deliveryCity);
  const candidates = exact.length ? exact : matches;
  const label = clean(candidates[0]?.Present);
  if (
    !label ||
    candidates.some(
      (row) =>
        clean(row.Present) !== label ||
        (!exact.length &&
          (clean(row.MainDescription) !== city.name ||
            (row.Area &&
              city.area &&
              areaName(row.Area) !== areaName(city.area))))
    )
  )
    return null;
  return exact.length
    ? { ...city, label }
    : { ...city, label, unverified: true };
}
