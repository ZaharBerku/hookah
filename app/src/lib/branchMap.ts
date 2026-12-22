export const BRANCH_MAP_SDK =
  "https://integration-widget.novapost.com/sdk.min.js";

const BRANCH_LIMIT = 300;

export type MapDivision = {
  name?: string;
  shortName?: string;
  displayAddress?: string;
  addressParts?: { city?: string; region?: string };
};

export type Settlement = {
  Present: string;
  MainDescription: string;
  Area: string;
  Ref: string;
  DeliveryCity: string;
};

const clean = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

const SETTLEMENT_PREFIX = /^(?:м|місто|с|село|смт|с-ще|селище)(?:\.\s*|\s+)/u;

const cityKey = (value: string) =>
  clean(value)
    .toLowerCase()
    .replace(/[’'ʼ`]/gu, "'")
    .replace(SETTLEMENT_PREFIX, "")
    .trim();

export const branchLabel = (division: MapDivision): string =>
  (
    clean(division.name) ||
    [clean(division.shortName), clean(division.displayAddress)]
      .filter(Boolean)
      .join(", ")
  ).slice(0, BRANCH_LIMIT);

export const sameCity = (left: string, right: string): boolean => {
  const key = cityKey(left);
  return key !== "" && key === cityKey(right);
};

export const branchCity = (division: MapDivision): string => {
  const city = clean(division.addressParts?.city);
  const region = clean(division.addressParts?.region);
  return city && region ? `${city}, ${region}` : city;
};

export const pickSettlement = (
  addresses: Settlement[] | undefined,
  city: string,
  region?: string
): Settlement | undefined => {
  const named = (addresses ?? []).filter((address) =>
    sameCity(address.MainDescription, city)
  );
  if (named.length === 1) return named[0];
  const area = clean(region).toLowerCase();
  if (!area) return undefined;
  const inRegion = named.filter((address) => {
    const own = clean(address.Area).toLowerCase();
    return own !== "" && area.startsWith(own);
  });
  return inRegion.length === 1 ? inRegion[0] : undefined;
};
