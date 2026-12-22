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
};

const clean = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

const fold = (value: unknown) =>
  clean(value)
    .toLowerCase()
    .replace(/[’'ʼ`]/gu, "'");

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

export const staysInCity = (city: City, division: MapDivision): boolean => {
  const name = fold(city.name);
  const picked = fold(division.addressParts?.city);
  if (!name || (picked !== name && !picked.endsWith(` ${name}`))) return false;
  const area = fold(city.area);
  if (area && !fold(division.address).includes(area)) return false;
  const district = fold(division.addressParts?.region).split(" ")[0];
  return !district || fold(city.label).includes(district);
};
