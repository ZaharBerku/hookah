import type { AbstractIntlMessages } from "next-intl";

import type { ReadyCustomer } from "@/hooks/useCustomer";
import type { Customer, Profile } from "@/lib/accountClient";
import {
  type City,
  type Settlement,
  cityOf,
  settlementCity
} from "@/lib/branchMap";
import { LOOKUP_TEXT_LIMIT } from "@/lib/carrierLookup";
import type { CheckoutFormValues } from "@/lib/checkoutForm";
import type { DeliveryType } from "@/lib/delivery";
import { isStored, toDraft } from "@/lib/profileDraft";
import type { OptionsType } from "@/utils/types";

export type ResolvedDelivery = {
  deliveryType: DeliveryType;
  selectedCity: City;
  selectedBranch: OptionsType | null;
  street?: string;
  house?: string;
  apartment?: string;
};

type Warehouse = Record<string, string>;

export function warehouseOption(
  record: Warehouse,
  locale: string
): OptionsType | null {
  const label = (locale === "ru" && record.DescriptionRu) || record.Description;
  if (
    !record.Ref ||
    !label ||
    (record.WarehouseStatus && record.WarehouseStatus !== "Working")
  )
    return null;
  return { label, value: record.Ref };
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
  const warehouseCity = (record: Warehouse) =>
    settlementCity(
      locale === "ru" && record.SettlementDescriptionRu
        ? {
            ...record,
            SettlementDescription: record.SettlementDescriptionRu,
            SettlementAreaDescription:
              record.SettlementAreaDescriptionRu ||
              record.SettlementAreaDescription
          }
        : record
    );

  if (deliveryType === "warehouse" && warehouseRef) {
    const records = await warehouses(warehouseRef);
    const match = records.find((item) => item.Ref === warehouseRef);
    if (match) {
      const selectedCity = warehouseCity(match);
      if (selectedCity)
        return {
          deliveryType,
          selectedCity,
          selectedBranch: warehouseOption(match, locale)
        };
    }
  }
  let selectedCity = (await warehouses()).map(warehouseCity).find(Boolean);
  if (!selectedCity && saved.cityLabel) {
    const cityName = saved.cityLabel
      .split(",")[0]
      .replace(/^\S+\.\s+/u, "")
      .trim()
      .slice(0, LOOKUP_TEXT_LIMIT);
    const [area] = await lookup<{ Addresses: Settlement[] }>({
      method: "searchSettlements",
      cityName
    });
    const match = area?.Addresses?.find(
      (city) =>
        city.Ref === settlementRef && city.DeliveryCity === deliveryCityRef
    );
    if (match?.Present && match.MainDescription) selectedCity = cityOf(match);
  }
  if (!selectedCity) return null;
  if (deliveryType === "warehouse")
    return { deliveryType, selectedCity, selectedBranch: null };
  return {
    deliveryType,
    selectedCity,
    selectedBranch: null,
    street: saved.street,
    house: saved.house,
    apartment: saved.apartment
  };
}

export function toDefaultDelivery(
  values: CheckoutFormValues
): Profile["defaultDelivery"] {
  const { selectedCity, selectedBranch, city, deliveryType, warehouses } =
    values;
  if (
    !selectedCity?.value ||
    !selectedCity.deliveryCity ||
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
    if (!selectedBranch?.value || selectedBranch.label !== warehouses)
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

export async function saveOrderDefaults(
  { owner, revision, patch }: OrderDefaults,
  customer: Pick<ReadyCustomer, "sessionVersion" | "profile" | "save">
) {
  if (!owner || customer.sessionVersion !== owner || revision === undefined)
    return null;
  const stored = (profile: Profile) => {
    const { defaultDelivery, ...contacts } = patch;
    return (
      isStored(toDraft(profile), contacts) &&
      (!defaultDelivery ||
        sameDelivery(defaultDelivery, profile.defaultDelivery))
    );
  };
  if (stored(customer.profile)) return "saved";
  if (revision !== customer.profile.profileRevision) return "stale";
  const result = await customer.save(revision, patch);
  if (!result) return null;
  if (result.profile && stored(result.profile)) return "saved";
  return !("error" in result) || result.error === "STALE_PROFILE"
    ? "stale"
    : "failed";
}

export type OrderCompletion = {
  details: OrderDefaults;
  messages: AbstractIntlMessages;
  result?: ReturnType<typeof saveOrderDefaults>;
};

export function deliveryErrors(
  values: CheckoutFormValues,
  required: string,
  pick: string
) {
  const errors: Partial<Record<keyof CheckoutFormValues, string>> = {};
  if (
    !values.selectedCity?.deliveryCity ||
    values.selectedCity.label !== values.city
  )
    errors.city = pick;
  if (values.deliveryType === "warehouse") {
    if (
      !values.selectedBranch?.value ||
      values.selectedBranch.label !== values.warehouses
    )
      errors.warehouses = pick;
  } else {
    if (!values.street.trim()) errors.street = required;
    if (!values.house.trim()) errors.house = required;
  }
  return errors;
}
