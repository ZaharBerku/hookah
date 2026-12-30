import type { AbstractIntlMessages } from "next-intl";

import type { ReadyCustomer } from "@/hooks/useCustomer";
import type { Customer, Profile } from "@/lib/accountClient";
import { type City, type Settlement, cityOf } from "@/lib/branchMap";
import {
  LOOKUP_LAST_PAGE,
  LOOKUP_PAGE_SIZE,
  LOOKUP_TEXT_LIMIT
} from "@/lib/carrierLookup";
import type { CheckoutFormValues } from "@/lib/checkoutForm";
import type { DeliveryType } from "@/lib/delivery";
import { isStored, toDraft } from "@/lib/profileDraft";
import { withTimeout } from "@/lib/withTimeout";

export type ResolvedDelivery = {
  deliveryType: DeliveryType;
  selectedCity: City;
  selectedBranch: CheckoutFormValues["selectedBranch"];
  street?: string;
  house?: string;
  apartment?: string;
};

type Warehouse = Record<string, string>;
type SettlementPage = { Addresses: Settlement[]; TotalCount?: number | string };

export const warehouseUnavailable = (record: Warehouse) =>
  (record.WarehouseStatus && record.WarehouseStatus !== "Working") ||
  String(record.DenyToSelect) === "1";

export function warehouseOption(
  record: Warehouse,
  locale: string
): CheckoutFormValues["selectedBranch"] {
  if (!record.Ref || !record.Description || warehouseUnavailable(record))
    return null;
  const label = (locale === "ru" && record.DescriptionRu) || record.Description;
  return {
    label,
    value: record.Ref,
    orderLabel: record.Description,
    ...(record.WarehouseStatus === "Working" &&
      record.SettlementRef &&
      record.CityRef && {
        verified: {
          settlementRef: record.SettlementRef,
          deliveryCityRef: record.CityRef,
          warehouseRef: record.Ref
        }
      })
  };
}

export async function resolveDefaultDelivery(
  saved: Profile["defaultDelivery"],
  locale: string,
  signal?: AbortSignal
): Promise<ResolvedDelivery | null> {
  if (!saved?.settlementRef || !saved.deliveryCityRef) return null;
  const { settlementRef, deliveryCityRef, warehouseRef, deliveryType } = saved;
  if (deliveryType !== "courier" && deliveryType !== "warehouse") return null;
  const lookup = async <T>(
    query: Record<string, string | undefined>
  ): Promise<T[]> => {
    if (signal?.aborted) return [];
    const response = await fetch("/api/novaposhta", {
      method: "POST",
      signal,
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        location: locale,
        ...query
      })
    });
    const body = response.ok && (await response.json());
    if (!body?.success || !Array.isArray(body.data))
      throw new Error("Carrier unavailable");
    return body.data;
  };
  const warehouses = async (warehouseRef?: string) => {
    const records = await lookup<Warehouse>({
      method: "getWarehouses",
      settlementRef,
      warehouseRef
    });
    return records.filter(
      (item: Warehouse) =>
        item?.SettlementRef === settlementRef &&
        item.CityRef === deliveryCityRef
    );
  };
  const branch =
    deliveryType === "warehouse" && warehouseRef
      ? (await warehouses(warehouseRef)).find(
          (item) => item.Ref === warehouseRef
        )
      : undefined;
  const cityName = (
    branch?.SettlementDescription ||
    (await warehouses()).find((item) => item.SettlementDescription)
      ?.SettlementDescription ||
    saved.cityLabel
      ?.split(",")[0]
      .trim()
      .replace(/^(?:\S+\.\s*|[\p{Ll}-]+\s+(?=\p{Lu}))/u, "")
  )
    ?.trim()
    .slice(0, LOOKUP_TEXT_LIMIT);
  if (!cityName) return null;

  // Tracking needs the full region in Present. Warehouse descriptions can omit it.
  const seen = new Set<string>();
  let selectedCity: City | undefined;
  for (let page = 1; page <= LOOKUP_LAST_PAGE; page++) {
    const [area] = await lookup<SettlementPage>({
      method: "searchSettlements",
      location: "uk",
      page: String(page),
      cityName
    });
    const addresses = area?.Addresses;
    if (!addresses?.length) break;
    const match = addresses.find(
      (city) =>
        city.Ref === settlementRef && city.DeliveryCity === deliveryCityRef
    );
    if (match?.Present?.trim() && match.MainDescription) {
      selectedCity = cityOf(match);
      break;
    }
    const before = seen.size;
    for (const city of addresses) seen.add(city.Ref);
    const total = Number(area.TotalCount);
    if (
      seen.size === before ||
      (total > 0 ? seen.size >= total : addresses.length < LOOKUP_PAGE_SIZE)
    )
      break;
  }
  if (!selectedCity) return null;
  if (deliveryType === "warehouse")
    return {
      deliveryType,
      selectedCity,
      selectedBranch:
        branch?.WarehouseStatus === "Working"
          ? warehouseOption(branch, locale)
          : null
    };
  return {
    deliveryType,
    selectedCity,
    selectedBranch: null,
    street: saved.street,
    house: saved.house,
    apartment: saved.apartment
  };
}

function verifiedBranch({ selectedCity, selectedBranch }: CheckoutFormValues) {
  const verified = selectedBranch?.verified;
  return (
    verified &&
    verified.warehouseRef === selectedBranch.value &&
    verified.settlementRef === selectedCity?.value &&
    verified.deliveryCityRef === selectedCity.deliveryCity
  );
}

export function toDefaultDelivery(
  values: CheckoutFormValues
): Profile["defaultDelivery"] {
  const { selectedCity, selectedBranch, city, deliveryType, warehouses } =
    values;
  if (
    !selectedCity?.value ||
    !selectedCity.deliveryCity ||
    selectedCity.unverified ||
    city !== selectedCity.label
  )
    return null;
  const common = {
    deliveryType,
    settlementRef: selectedCity.value,
    deliveryCityRef: selectedCity.deliveryCity,
    cityLabel: city
  };
  if (deliveryType === "warehouse") {
    if (
      !selectedBranch?.value ||
      selectedBranch.label !== warehouses ||
      !verifiedBranch(values)
    )
      return null;
    return {
      ...common,
      warehouseRef: selectedBranch.value,
      warehouseLabel: warehouses
    };
  }
  const street = values.street.trim(),
    house = values.house.trim(),
    apartment = values.apartment.trim();
  return street && house
    ? { ...common, street, house, ...(apartment && { apartment }) }
    : null;
}

export function orderDefaults(
  values: CheckoutFormValues,
  customer: Customer | null,
  save = false
) {
  const { name, lastName, phone } = values;
  const defaultDelivery = toDefaultDelivery(values);
  return {
    patch: {
      name,
      lastName,
      phone: phone ?? "",
      ...(defaultDelivery && { defaultDelivery })
    },
    owner: customer?.sessionVersion,
    revision: customer?.profile.profileRevision,
    save: Boolean(save && defaultDelivery && customer)
  };
}

export type OrderDefaults = ReturnType<typeof orderDefaults>;

export function sameDelivery(
  a: Profile["defaultDelivery"],
  b: Profile["defaultDelivery"]
) {
  if (!a || !b) return a === b;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(
      ([key, value]) =>
        b[key] === value.trim().replace(/\s+/g, " ").normalize("NFC")
    )
  );
}

export function defaultsStored(
  profile: Profile,
  { defaultDelivery, ...contacts }: OrderDefaults["patch"]
) {
  if (!isStored(toDraft(profile), contacts)) return false;
  if (!defaultDelivery) return true;
  const saved = profile.defaultDelivery;
  if (!saved) return false;
  const address = (delivery: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(delivery).filter(
        ([key]) => key !== "cityLabel" && key !== "warehouseLabel"
      )
    );
  return sameDelivery(address(defaultDelivery), address(saved));
}

const PROFILE_SAVE_TIMEOUT_MS = 12_000;

export async function saveOrderDefaults(
  { owner, revision, patch }: OrderDefaults,
  customer: Pick<ReadyCustomer, "sessionVersion" | "profile" | "save">
) {
  if (!owner || customer.sessionVersion !== owner || revision === undefined)
    return null;
  if (defaultsStored(customer.profile, patch)) return "saved";
  if (revision !== customer.profile.profileRevision) return "stale";
  const request = new AbortController();
  const result = await withTimeout(
    customer.save(revision, patch, request),
    PROFILE_SAVE_TIMEOUT_MS,
    "Profile save timed out",
    () => request.abort()
  ).catch(() => ({ error: "UNAVAILABLE" }));
  if (!result) return null;
  if (
    "profile" in result &&
    result.profile &&
    defaultsStored(result.profile, patch)
  )
    return "saved";
  return !("error" in result) || result.error === "STALE_PROFILE"
    ? "stale"
    : "failed";
}

export type OrderCompletion = {
  orderRef?: string;
  details: OrderDefaults;
  messages: AbstractIntlMessages;
  result?: ReturnType<typeof saveOrderDefaults>;
};

export type OrderConfirmation = {
  confirmation?: string;
  basketChanged?: boolean;
  noCall?: boolean;
} & (
  | OrderCompletion
  | {
      orderRef: string;
      messages: AbstractIntlMessages;
      details?: undefined;
      result?: undefined;
    }
  | {
      orderRef?: undefined;
      messages?: undefined;
      details?: undefined;
      result?: undefined;
    }
);

export function deliveryErrors(
  values: CheckoutFormValues,
  required: string,
  pick: string,
  reselect = pick
) {
  const errors: Partial<Record<keyof CheckoutFormValues, string>> = {};
  if (
    !values.selectedCity?.value ||
    !values.selectedCity.deliveryCity ||
    values.selectedCity.label !== values.city
  )
    errors.city = pick;
  else if (values.selectedCity.unverified) errors.city = reselect;
  if (values.deliveryType === "warehouse") {
    if (
      !values.selectedBranch?.value ||
      values.selectedBranch.label !== values.warehouses
    )
      errors.warehouses = pick;
    else if (!errors.city && !verifiedBranch(values))
      errors.warehouses = reselect;
  } else {
    if (!values.street.trim()) errors.street = required;
    if (!values.house.trim()) errors.house = required;
  }
  return errors;
}
